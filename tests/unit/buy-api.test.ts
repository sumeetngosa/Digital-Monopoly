import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * P4T-T02: the buy route, and the two pure helpers behind it.
 *
 * The buy itself is `buy_holding`'s — the route sends ids and maps its refusals.
 * What these tests pin down is the wiring: the session and §8's body before any
 * read, the game's host and status before the function is called, the one RPC
 * call with no amount in it, and that the answer is read rather than trusted.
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

      for (const method of ["select", "eq", "in", "limit", "insert", "overrideTypes"]) {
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

import { POST as buy } from "@/app/api/games/[id]/holdings/[holdingId]/route";
import {
  HOLDING_MESSAGES,
  checkBuyBody,
  readHoldingActionResult,
} from "@/lib/holdings";

const GAME_ID = "11111111-1111-1111-1111-111111111111";
const HOLDING_ID = "dddddddd-0000-0000-0000-000000000001";
const ALICE = "aaaaaaaa-0000-0000-0000-000000000001";
const USER = "user_a";

const game = { id: GAME_ID, status: "active" };

const holdingRow = (over: Record<string, unknown> = {}) => ({
  id: HOLDING_ID,
  game_id: GAME_ID,
  space_id: "us:01",
  owner_player_id: ALICE,
  houses: 0,
  mortgaged: false,
  version: 2,
  ...over,
});

const buyRow = (over: Record<string, unknown> = {}) => ({
  id: "eeeeeeee-0000-0000-0000-000000000001",
  game_id: GAME_ID,
  kind: "buy_property",
  from_player_id: ALICE,
  to_player_id: null,
  amount: 6000,
  holding_id: HOLDING_ID,
  batch_id: null,
  memo: null,
  reverses_transaction_id: null,
  idempotency_key: `buy:${HOLDING_ID}:1`,
  created_by: USER,
  created_at: "2026-12-14T10:00:00Z",
  ...over,
});

function body(over: Record<string, unknown> = {}) {
  return new Request("http://localhost/api", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "buy", playerId: ALICE, ...over }),
  });
}

function rawBody(text: string) {
  return new Request("http://localhost/api", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: text,
  });
}

function context(id = GAME_ID, holdingId = HOLDING_ID) {
  return { params: Promise.resolve({ id, holdingId }) };
}

function queue(table: string, ...results: Queued[]) {
  mocks.results.set(table, results);
}

beforeEach(() => {
  mocks.calls.length = 0;
  mocks.rpcCalls.length = 0;
  mocks.results.clear();
  mocks.setRpc({ data: null, error: null });
  mocks.userId = USER;
});

describe("the session and §8's body come first (§9 rule 17)", () => {
  it("answers 401 with no session, and touches nothing", async () => {
    mocks.userId = null;

    const response = await buy(body(), context());

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "no_session" },
    });
    expect(mocks.calls).toHaveLength(0);
    expect(mocks.rpcCalls).toHaveLength(0);
  });

  it("answers 404 for a malformed game or holding id, before any read", async () => {
    const badGame = await buy(body(), context("not-a-uuid", HOLDING_ID));
    const badHolding = await buy(body(), context(GAME_ID, "not-a-uuid"));

    expect(badGame.status).toBe(404);
    expect(badHolding.status).toBe(404);
    expect(mocks.calls).toHaveLength(0);
    expect(mocks.rpcCalls).toHaveLength(0);
  });

  it("refuses an unreadable or non-buy body, and a missing buyer", async () => {
    const requests = [
      rawBody("not json"),
      body({ action: "sell_house" }),
      body({ action: "build_hotel" }),
      body({ playerId: undefined }),
      body({ playerId: "not-a-uuid" }),
      new Request("http://localhost/api", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify([]),
      }),
    ];

    for (const request of requests) {
      const response = await buy(request, context());

      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toMatchObject({
        error: { code: "validation" },
      });
    }

    expect(mocks.calls).toHaveLength(0);
    expect(mocks.rpcCalls).toHaveLength(0);
  });
});

describe("the game has to be the caller's and active", () => {
  it("answers 404 for a game that is not theirs", async () => {
    queue("games", { data: [], error: null });

    const response = await buy(body(), context());

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "not_found" },
    });
    expect(mocks.rpcCalls).toHaveLength(0);
  });

  it("refuses a game that has not started or has ended, before the function", async () => {
    for (const status of ["setup", "ended"]) {
      mocks.results.clear();
      queue("games", { data: [{ ...game, status }], error: null });

      const response = await buy(body(), context());

      expect(response.status).toBe(409);
      await expect(response.json()).resolves.toMatchObject({
        error: { code: "conflict" },
      });
    }

    expect(mocks.rpcCalls).toHaveLength(0);
  });

  it("answers 500 when the game read fails, and never calls the function", async () => {
    queue("games", { data: null, error: { code: "42501" } });

    const response = await buy(body(), context());

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "server_error" },
    });
    expect(mocks.rpcCalls).toHaveLength(0);
  });
});

describe("the buy is one call to the function, with no amount in it", () => {
  it("sends the game, the holding and the buyer, and answers with both rows", async () => {
    queue("games", { data: [game], error: null });
    mocks.setRpc({ data: { holding: holdingRow(), transaction: buyRow() }, error: null });

    // An amount in the request has nowhere to go: the price is the board's.
    const response = await buy(body({ amount: 1 }), context());
    const payload = (await response.json()) as {
      data: {
        holding: { owner_player_id: string; version: number };
        transaction: { kind: string; amount: number };
      };
    };

    expect(response.status).toBe(201);
    expect(payload.data.holding).toMatchObject({
      owner_player_id: ALICE,
      version: 2,
    });
    expect(payload.data.transaction).toMatchObject({
      kind: "buy_property",
      amount: 6000,
    });

    expect(mocks.rpcCalls).toEqual([
      {
        name: "buy_holding",
        args: {
          p_game_id: GAME_ID,
          p_holding_id: HOLDING_ID,
          p_player_id: ALICE,
        },
      },
    ]);

    // The route wrote nothing itself, and did not touch the ledger to answer.
    expect(mocks.calls.some((call) => call.method === "insert")).toBe(false);
    expect(mocks.calls.some((call) => call.table === "transactions")).toBe(false);
  });

  it("maps an owned space to 409, not a second debit", async () => {
    queue("games", { data: [game], error: null });
    mocks.setRpc({
      data: null,
      error: { code: "23505", message: "That space is already owned." },
    });

    const response = await buy(body(), context());

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "conflict", message: "That space is already owned." },
    });
  });

  it("maps a rule refusal to 422 and a missing holding to 404", async () => {
    queue("games", { data: [game], error: null });
    mocks.setRpc({
      data: null,
      error: {
        code: "P0001",
        message: "That player cannot buy — they are not at this table, or are out.",
      },
    });

    const refused = await buy(body(), context());
    expect(refused.status).toBe(422);
    await expect(refused.json()).resolves.toMatchObject({
      error: { code: "rule_refused", message: expect.stringContaining("cannot buy") },
    });

    mocks.setRpc({ data: null, error: { code: "P0002", message: "no such holding" } });

    const missing = await buy(body(), context());
    expect(missing.status).toBe(404);
    await expect(missing.json()).resolves.toMatchObject({
      error: { code: "not_found", message: HOLDING_MESSAGES.notFound },
    });
  });

  it("does not dress a database failure as a client error", async () => {
    queue("games", { data: [game], error: null });
    mocks.setRpc({ data: null, error: { code: "42P01", message: "undefined_table" } });

    const response = await buy(body(), context());

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "server_error" },
    });
  });

  it("refuses an answer that does not describe one purchase", async () => {
    for (const data of [
      null,
      { holding: holdingRow(), transaction: buyRow({ kind: "rent" }) },
      { holding: holdingRow(), transaction: buyRow({ holding_id: "another" }) },
      { holding: holdingRow(), transaction: buyRow({ to_player_id: ALICE }) },
      { holding: holdingRow({ owner_player_id: null }), transaction: buyRow() },
    ]) {
      mocks.results.clear();
      queue("games", { data: [game], error: null });
      mocks.setRpc({ data, error: null });

      const response = await buy(body(), context());

      expect(response.status).toBe(500);
      await expect(response.json()).resolves.toMatchObject({
        error: { code: "server_error" },
      });
    }
  });
});

describe("the two pure helpers", () => {
  it("checkBuyBody accepts exactly §8's buy body", () => {
    expect(checkBuyBody({ action: "buy", playerId: ALICE })).toEqual({
      allowed: true,
      body: { action: "buy", playerId: ALICE },
    });

    for (const bad of [
      null,
      [],
      {},
      { action: "buy" },
      { action: "buy", playerId: "nope" },
      { action: "sell_house", playerId: ALICE },
    ]) {
      expect(checkBuyBody(bad).allowed).toBe(false);
    }
  });

  it("readHoldingActionResult accepts one purchase and nothing else", () => {
    expect(readHoldingActionResult({ holding: holdingRow(), transaction: buyRow() })).toEqual({
      holding: holdingRow(),
      transaction: buyRow(),
    });

    for (const bad of [
      null,
      {},
      { holding: holdingRow(), transaction: buyRow({ kind: "rent" }) },
      { holding: holdingRow(), transaction: buyRow({ game_id: "other game" }) },
      { holding: holdingRow(), transaction: buyRow({ holding_id: "other holding" }) },
      { holding: holdingRow(), transaction: buyRow({ to_player_id: ALICE }) },
      { holding: holdingRow({ owner_player_id: null }), transaction: buyRow() },
      {
        holding: holdingRow({ owner_player_id: ALICE }),
        transaction: buyRow({ from_player_id: "bbbbbbbb-0000-0000-0000-000000000001" }),
      },
      { holding: { ...holdingRow(), version: "2" }, transaction: buyRow() },
    ]) {
      expect(readHoldingActionResult(bad)).toBeNull();
    }
  });
});
