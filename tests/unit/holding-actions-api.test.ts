import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * P4T-T03: the six holding actions on the route.
 *
 * The rules and the amounts are `apply_holding_action`'s; the route only parses
 * §8's body, resolves the holding's game and maps the function's refusals. These
 * tests pin that wiring down for every action, plus the 409/422/404 mapping and
 * the two pure helpers.
 */

type Queued = { data: unknown; error: unknown };

const mocks = vi.hoisted(() => {
  const calls: { table: string; method: string; args: unknown[] }[] = [];
  const rpcCalls: { name: string; args: Record<string, unknown> }[] = [];
  const results = new Map<string, Queued[]>();
  let rpcResult: Queued = { data: null, error: null };

  const client = {
    from(table: string) {
      const chain: Record<string, unknown> = {};

      const step =
        (method: string) =>
        (...args: unknown[]) => {
          calls.push({ table, method, args });
          return chain;
        };

      for (const method of [
        "select",
        "eq",
        "in",
        "limit",
        "insert",
        "update",
        "overrideTypes",
      ]) {
        chain[method] = step(method);
      }

      chain.then = (resolve: (value: unknown) => unknown) => {
        const queue = results.get(table) ?? [];
        const next = queue.length > 1 ? (queue.shift() as Queued) : (queue[0] as Queued);
        return Promise.resolve(next ?? { data: null, error: null }).then(resolve);
      };

      return chain;
    },
    rpc: (name: string, args: Record<string, unknown>) => {
      rpcCalls.push({ name, args });
      return {
        then: (resolve: (value: unknown) => unknown) =>
          Promise.resolve(rpcResult).then(resolve),
      };
    },
  };

  return {
    calls,
    rpcCalls,
    results,
    client,
    userId: null as string | null,
    setRpc: (result: Queued) => {
      rpcResult = result;
    },
  };
});

vi.mock("@clerk/nextjs/server", () => ({
  auth: () =>
    Promise.resolve({ userId: mocks.userId, getToken: () => Promise.resolve("token") }),
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: () => Promise.resolve(mocks.client),
}));

import { POST as changeHolding } from "@/app/api/holdings/[id]/route";
import {
  HOLDING_ACTIONS,
  HOLDING_MESSAGES,
  checkHoldingActionBody,
  isHoldingAction,
  readHoldingActionOutcome,
} from "@/lib/holdings";

const GAME_ID = "11111111-1111-1111-1111-111111111111";
const HOLDING_ID = "dddddddd-0000-0000-0000-000000000001";
const ALICE = "aaaaaaaa-0000-0000-0000-000000000001";
const USER = "user_a";

const holdingRef = { id: HOLDING_ID, game_id: GAME_ID };
const game = { id: GAME_ID, status: "active" };

const holdingRow = (over: Record<string, unknown> = {}) => ({
  id: HOLDING_ID,
  game_id: GAME_ID,
  space_id: "us:01",
  owner_player_id: ALICE,
  houses: 1,
  mortgaged: false,
  version: 3,
  ...over,
});

const DEBIT_KINDS = ["build_house", "build_hotel", "redeem"];

const txnRow = (kind: string, over: Record<string, unknown> = {}) => {
  const debits = DEBIT_KINDS.includes(kind);

  return {
    id: "eeeeeeee-0000-0000-0000-000000000001",
    game_id: GAME_ID,
    kind,
    from_player_id: debits ? ALICE : null,
    to_player_id: debits ? null : ALICE,
    amount: 5000,
    holding_id: HOLDING_ID,
    batch_id: null,
    memo: null,
    reverses_transaction_id: null,
    idempotency_key: `holding:${HOLDING_ID}:${kind}:2`,
    created_by: USER,
    created_at: "2026-12-14T10:00:00Z",
    ...over,
  };
};

function body(over: Record<string, unknown> = {}) {
  return new Request("http://localhost/api", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "build_house", version: 2, ...over }),
  });
}

function rawBody(text: string) {
  return new Request("http://localhost/api", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: text,
  });
}

function context(id = HOLDING_ID) {
  return { params: Promise.resolve({ id }) };
}

function queue(table: string, ...results: Queued[]) {
  mocks.results.set(table, results);
}

function reset() {
  mocks.calls.length = 0;
  mocks.rpcCalls.length = 0;
  mocks.results.clear();
  mocks.setRpc({ data: null, error: null });
  mocks.userId = USER;
}

beforeEach(reset);

function successFor(action: string) {
  mocks.calls.length = 0;
  mocks.rpcCalls.length = 0;
  mocks.results.clear();
  queue("holdings", { data: [holdingRef], error: null });
  queue("games", { data: [game], error: null });
  mocks.setRpc({
    data: { holding: holdingRow(), transaction: txnRow(action) },
    error: null,
  });
}

describe("the session and §8's body come first (§9 rule 17)", () => {
  it("answers 401 with no session, and touches nothing", async () => {
    mocks.userId = null;

    const response = await changeHolding(body(), context());

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "no_session" },
    });
    expect(mocks.calls).toHaveLength(0);
    expect(mocks.rpcCalls).toHaveLength(0);
  });

  it("answers 404 for a malformed holding id, before any read", async () => {
    const response = await changeHolding(body(), context("not-a-uuid"));

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "not_found" },
    });
    expect(mocks.calls).toHaveLength(0);
    expect(mocks.rpcCalls).toHaveLength(0);
  });

  it("refuses an unreadable body, an unknown action, and a bad version", async () => {
    const requests = [
      rawBody("not json"),
      new Request("http://localhost/api", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify([]),
      }),
      body({ action: "buy" }),
      body({ action: "pay_bank" }),
      body({ action: "collect" }),
      body({ version: undefined }),
      body({ version: "2" }),
      body({ version: 0 }),
      body({ version: -1 }),
      body({ version: 1.5 }),
      body({ version: null }),
    ];

    for (const request of requests) {
      const response = await changeHolding(request, context());

      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toMatchObject({
        error: { code: "validation" },
      });
    }

    expect(mocks.calls).toHaveLength(0);
    expect(mocks.rpcCalls).toHaveLength(0);
  });
});

describe("the holding has to exist and be the caller's", () => {
  it("answers 404 for a holding the caller cannot see", async () => {
    queue("holdings", { data: [], error: null });

    const response = await changeHolding(body(), context());

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "not_found", message: HOLDING_MESSAGES.notFound },
    });
    expect(mocks.rpcCalls).toHaveLength(0);
  });

  it("answers 500 when the holding read fails", async () => {
    queue("holdings", { data: null, error: { code: "42501" } });

    const response = await changeHolding(body(), context());

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "server_error" },
    });
    expect(mocks.rpcCalls).toHaveLength(0);
  });

  it("answers 404 for a missing game and 500 for a failed game read", async () => {
    queue("holdings", { data: [holdingRef], error: null });
    queue("games", { data: [], error: null });

    const missing = await changeHolding(body(), context());
    expect(missing.status).toBe(404);

    reset();
    queue("holdings", { data: [holdingRef], error: null });
    queue("games", { data: null, error: { code: "42501" } });

    const failed = await changeHolding(body(), context());
    expect(failed.status).toBe(500);

    expect(mocks.rpcCalls).toHaveLength(0);
  });

  it("refuses a game that has not started or has ended, before the function", async () => {
    for (const status of ["setup", "ended"]) {
      reset();
      queue("holdings", { data: [holdingRef], error: null });
      queue("games", { data: [{ ...game, status }], error: null });

      const response = await changeHolding(body(), context());

      expect(response.status).toBe(409);
      await expect(response.json()).resolves.toMatchObject({
        error: { code: "conflict" },
      });
    }

    expect(mocks.rpcCalls).toHaveLength(0);
  });
});

describe("every action is one call to the function", () => {
  it("sends the resolved game, the holding, the action and the version", async () => {
    for (const action of HOLDING_ACTIONS) {
      successFor(action);

      const response = await changeHolding(body({ action, version: 2 }), context());
      const payload = (await response.json()) as {
        data: { transaction: { kind: string } };
      };

      expect(response.status, action).toBe(201);
      expect(payload.data.transaction.kind).toBe(action);
      expect(mocks.rpcCalls).toEqual([
        {
          name: "apply_holding_action",
          args: {
            p_game_id: GAME_ID,
            p_holding_id: HOLDING_ID,
            p_action: action,
            p_version: 2,
          },
        },
      ]);

      // The route never writes a row itself; the function is the whole write.
      expect(mocks.calls.some((call) => call.method === "insert")).toBe(false);
      expect(mocks.calls.some((call) => call.method === "update")).toBe(false);
    }
  });

  it("maps a stale version to 409, not a silent overwrite", async () => {
    queue("holdings", { data: [holdingRef], error: null });
    queue("games", { data: [game], error: null });
    mocks.setRpc({
      data: null,
      error: {
        code: "23505",
        message: "That space changed since you looked at it. Reopen it and try again.",
      },
    });

    const response = await changeHolding(body({ version: 1 }), context());

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "conflict", message: expect.stringContaining("changed") },
    });
  });

  it("maps an illegal action to 422 and a missing holding to 404", async () => {
    queue("holdings", { data: [holdingRef], error: null });
    queue("games", { data: [game], error: null });
    mocks.setRpc({
      data: null,
      error: {
        code: "P0001",
        message: "Build evenly: every street in the group needs a house first.",
      },
    });

    const refused = await changeHolding(body(), context());
    expect(refused.status).toBe(422);
    await expect(refused.json()).resolves.toMatchObject({
      error: { code: "rule_refused", message: expect.stringContaining("evenly") },
    });

    mocks.setRpc({ data: null, error: { code: "P0002", message: "no such holding" } });

    const missing = await changeHolding(body(), context());
    expect(missing.status).toBe(404);
    await expect(missing.json()).resolves.toMatchObject({
      error: { code: "not_found", message: HOLDING_MESSAGES.notFound },
    });
  });

  it("does not dress a database failure as a client error", async () => {
    queue("holdings", { data: [holdingRef], error: null });
    queue("games", { data: [game], error: null });
    mocks.setRpc({ data: null, error: { code: "42P01", message: "undefined_table" } });

    const response = await changeHolding(body(), context());

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "server_error" },
    });
  });

  it("refuses an answer that does not describe the action", async () => {
    for (const data of [
      null,
      { holding: holdingRow(), transaction: txnRow("buy_property") },
      { holding: holdingRow(), transaction: txnRow("build_house", { to_player_id: ALICE }) },
      { holding: holdingRow(), transaction: txnRow("sell_house", { from_player_id: ALICE }) },
      { holding: holdingRow(), transaction: txnRow("build_house", { holding_id: "other" }) },
      { holding: holdingRow(), transaction: txnRow("build_house", { amount: 0 }) },
      { holding: holdingRow({ owner_player_id: null }), transaction: txnRow("build_house") },
    ]) {
      reset();
      queue("holdings", { data: [holdingRef], error: null });
      queue("games", { data: [game], error: null });
      mocks.setRpc({ data, error: null });

      const response = await changeHolding(body(), context());

      expect(response.status).toBe(500);
      await expect(response.json()).resolves.toMatchObject({
        error: { code: "server_error" },
      });
    }
  });
});

describe("the two pure helpers", () => {
  it("checkHoldingActionBody accepts exactly `{ action, version }`", () => {
    for (const action of HOLDING_ACTIONS) {
      expect(checkHoldingActionBody({ action, version: 4 })).toEqual({
        allowed: true,
        body: { action, version: 4 },
      });
    }

    for (const bad of [
      null,
      [],
      {},
      { action: "buy", version: 1 },
      { action: "build_house" },
      { action: "build_house", version: "1" },
      { action: "build_house", version: 0 },
      { action: "build_house", version: 2.5 },
    ]) {
      expect(checkHoldingActionBody(bad).allowed).toBe(false);
    }
  });

  it("isHoldingAction knows the six and nothing else", () => {
    expect([...HOLDING_ACTIONS]).toEqual([
      "build_house",
      "sell_house",
      "build_hotel",
      "sell_hotel",
      "mortgage",
      "redeem",
    ]);

    for (const action of HOLDING_ACTIONS) {
      expect(isHoldingAction(action)).toBe(true);
    }

    for (const other of ["buy", "pay_bank", "collect", "rent", "bankruptcy", 1, null]) {
      expect(isHoldingAction(other)).toBe(false);
    }
  });

  it("readHoldingActionOutcome accepts the right direction for each action", () => {
    for (const action of HOLDING_ACTIONS) {
      expect(
        readHoldingActionOutcome({
          holding: holdingRow(),
          transaction: txnRow(action),
        }),
      ).toMatchObject({
        holding: { id: HOLDING_ID },
        transaction: { kind: action },
      });
    }

    for (const bad of [
      null,
      {},
      { holding: holdingRow(), transaction: txnRow("buy_property") },
      { holding: holdingRow(), transaction: txnRow("build_house", { to_player_id: ALICE }) },
      { holding: holdingRow(), transaction: txnRow("mortgage", { from_player_id: ALICE }) },
      { holding: holdingRow(), transaction: txnRow("build_house", { game_id: "other" }) },
      { holding: holdingRow(), transaction: txnRow("build_house", { holding_id: "other" }) },
      { holding: holdingRow(), transaction: txnRow("build_house", { amount: 0 }) },
      { holding: holdingRow({ owner_player_id: null }), transaction: txnRow("build_house") },
    ]) {
      expect(readHoldingActionOutcome(bad)).toBeNull();
    }
  });
});
