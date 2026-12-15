import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * P4T-T04: the rent route, and the two pure helpers behind it.
 *
 * The rent itself is `charge_rent`'s — the route sends ids, an optional dice
 * total and the key, and maps the function's refusals. What these tests pin down
 * is the wiring: the session and §8's body before any read, the game's host and
 * status before the function is called, the one RPC call with **no amount in
 * it**, and that the answer (amount, working and row) is read rather than
 * trusted.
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

      for (const method of ["select", "eq", "in", "limit", "insert", "update", "overrideTypes"]) {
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

import { POST as chargeRent } from "@/app/api/games/[id]/rent/route";
import {
  RENT_MESSAGES,
  checkRentBody,
  readRentResult,
} from "@/lib/rent";
import type { RentWorking } from "@/lib/types";

const GAME_ID = "11111111-1111-1111-1111-111111111111";
const HOLDING_ID = "dddddddd-0000-0000-0000-000000000001";
const ALICE = "aaaaaaaa-0000-0000-0000-000000000001";
const BOB = "bbbbbbbb-0000-0000-0000-000000000002";
const USER = "user_a";
const KEY = "rent-attempt-1";

const game = { id: GAME_ID, status: "active" };

const working = (over: Partial<RentWorking> = {}): RentWorking => ({
  basis: "street",
  ownedInGroup: 2,
  doubled: true,
  diceTotal: null,
  ...over,
});

const rentRow = (over: Record<string, unknown> = {}) => ({
  id: "eeeeeeee-0000-0000-0000-000000000001",
  game_id: GAME_ID,
  kind: "rent",
  from_player_id: ALICE,
  to_player_id: BOB,
  amount: 400,
  holding_id: HOLDING_ID,
  batch_id: null,
  memo: null,
  reverses_transaction_id: null,
  idempotency_key: KEY,
  created_by: USER,
  created_at: "2026-12-14T10:00:00Z",
  ...over,
});

const result = (over: Record<string, unknown> = {}) => ({
  rent: 400,
  working: working(),
  transaction: rentRow(),
  ...over,
});

function body(over: Record<string, unknown> = {}) {
  return new Request("http://localhost/api", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      holdingId: HOLDING_ID,
      payerPlayerId: ALICE,
      idempotencyKey: KEY,
      ...over,
    }),
  });
}

function rawBody(text: string) {
  return new Request("http://localhost/api", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: text,
  });
}

function context(id = GAME_ID) {
  return { params: Promise.resolve({ id }) };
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

    const response = await chargeRent(body(), context());

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "no_session" },
    });
    expect(mocks.calls).toHaveLength(0);
    expect(mocks.rpcCalls).toHaveLength(0);
  });

  it("answers 404 for a malformed game id, before any read", async () => {
    const response = await chargeRent(body(), context("not-a-uuid"));

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "not_found" },
    });
    expect(mocks.calls).toHaveLength(0);
    expect(mocks.rpcCalls).toHaveLength(0);
  });

  it("refuses an unreadable body, bad ids, a bad key and a bad dice total", async () => {
    const requests = [
      rawBody("not json"),
      new Request("http://localhost/api", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify([]),
      }),
      body({ holdingId: undefined }),
      body({ holdingId: "not-a-uuid" }),
      body({ payerPlayerId: undefined }),
      body({ payerPlayerId: "not-a-uuid" }),
      body({ idempotencyKey: undefined }),
      body({ idempotencyKey: "   " }),
      body({ idempotencyKey: "k".repeat(201) }),
      body({ diceTotal: 0 }),
      body({ diceTotal: 1 }),
      body({ diceTotal: 13 }),
      body({ diceTotal: 7.5 }),
      body({ diceTotal: "7" }),
    ];

    for (const request of requests) {
      const response = await chargeRent(request, context());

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

    const response = await chargeRent(body(), context());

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

      const response = await chargeRent(body(), context());

      expect(response.status).toBe(409);
      await expect(response.json()).resolves.toMatchObject({
        error: { code: "conflict" },
      });
    }

    expect(mocks.rpcCalls).toHaveLength(0);
  });

  it("answers 500 when the game read fails, and never calls the function", async () => {
    queue("games", { data: null, error: { code: "42501" } });

    const response = await chargeRent(body(), context());

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "server_error" },
    });
    expect(mocks.rpcCalls).toHaveLength(0);
  });
});

describe("the rent is one call to the function, with no amount in it", () => {
  it("sends the ids, no dice total for a street, and the key", async () => {
    queue("games", { data: [game], error: null });
    mocks.setRpc({ data: result(), error: null });

    // An amount in the request has nowhere to go: the rent is the board's.
    const response = await chargeRent(
      body({ amount: 999999, rent: 1 }),
      context(),
    );
    const payload = (await response.json()) as {
      data: {
        rent: number;
        working: RentWorking;
        transaction: { kind: string; amount: number; from_player_id: string; to_player_id: string };
      };
    };

    expect(response.status).toBe(201);
    expect(payload.data.rent).toBe(400);
    expect(payload.data.working).toEqual(working());
    expect(payload.data.transaction).toMatchObject({
      kind: "rent",
      amount: 400,
      from_player_id: ALICE,
      to_player_id: BOB,
    });

    expect(mocks.rpcCalls).toEqual([
      {
        name: "charge_rent",
        args: {
          p_game_id: GAME_ID,
          p_holding_id: HOLDING_ID,
          p_payer_player_id: ALICE,
          p_dice_total: null,
          p_idempotency_key: KEY,
        },
      },
    ]);

    // The route wrote nothing itself, and did not touch the ledger to answer.
    expect(mocks.calls.some((call) => call.method === "insert")).toBe(false);
    expect(mocks.calls.some((call) => call.method === "update")).toBe(false);
    expect(mocks.calls.some((call) => call.table === "transactions")).toBe(false);
  });

  it("sends a utility's dice total through unchanged", async () => {
    queue("games", { data: [game], error: null });
    mocks.setRpc({
      data: result({
        rent: 2800,
        working: working({
          basis: "utility",
          ownedInGroup: 1,
          doubled: false,
          diceTotal: 7,
        }),
        transaction: rentRow({ amount: 2800 }),
      }),
      error: null,
    });

    const response = await chargeRent(body({ diceTotal: 7 }), context());

    expect(response.status).toBe(201);
    expect(mocks.rpcCalls[0].args.p_dice_total).toBe(7);
  });

  it("maps a replayed key to 409, not a second charge", async () => {
    queue("games", { data: [game], error: null });
    mocks.setRpc({
      data: null,
      error: { code: "23505", message: "That rent was already charged." },
    });

    const response = await chargeRent(body(), context());

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "conflict", message: "That rent was already charged." },
    });
  });

  it("maps a rule refusal to 422 and a missing space to 404", async () => {
    queue("games", { data: [game], error: null });
    mocks.setRpc({
      data: null,
      error: { code: "P0001", message: RENT_MESSAGES.mortgaged },
    });

    const refused = await chargeRent(body(), context());
    expect(refused.status).toBe(422);
    await expect(refused.json()).resolves.toMatchObject({
      error: { code: "rule_refused", message: RENT_MESSAGES.mortgaged },
    });

    mocks.setRpc({ data: null, error: { code: "P0002", message: "no such holding" } });

    const missing = await chargeRent(body(), context());
    expect(missing.status).toBe(404);
    await expect(missing.json()).resolves.toMatchObject({
      error: { code: "not_found", message: RENT_MESSAGES.notFound },
    });
  });

  it("maps a function's bad argument to 400", async () => {
    queue("games", { data: [game], error: null });
    mocks.setRpc({
      data: null,
      error: { code: "22023", message: RENT_MESSAGES.diceRequired },
    });

    const response = await chargeRent(body(), context());

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "validation", message: RENT_MESSAGES.diceRequired },
    });
  });

  it("does not dress a database failure as a client error", async () => {
    queue("games", { data: [game], error: null });
    mocks.setRpc({ data: null, error: { code: "42P01", message: "undefined_table" } });

    const response = await chargeRent(body(), context());

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "server_error" },
    });
  });

  it("refuses an answer that does not describe one rent", async () => {
    for (const data of [
      null,
      result({ transaction: rentRow({ kind: "pay_player" }) }),
      result({ transaction: rentRow({ amount: 401 }) }),
      result({ transaction: rentRow({ holding_id: null }) }),
      result({ transaction: rentRow({ to_player_id: null }) }),
      result({ transaction: rentRow({ to_player_id: ALICE }) }),
      result({ transaction: rentRow({ game_id: "other game" }) }),
      result({ rent: 0 }),
      result({
        rent: 5000,
        working: working({ basis: "railroad", ownedInGroup: 1, doubled: false, diceTotal: null }),
        transaction: rentRow({ amount: 5000 }),
      }),
    ]) {
      mocks.results.clear();
      queue("games", { data: [game], error: null });
      mocks.setRpc({ data, error: null });

      const response = await chargeRent(body(), context());

      expect(response.status).toBe(500);
      await expect(response.json()).resolves.toMatchObject({
        error: { code: "server_error" },
      });
    }
  });
});

describe("the two pure helpers", () => {
  it("checkRentBody accepts exactly §8's rent body", () => {
    expect(checkRentBody({ holdingId: HOLDING_ID, payerPlayerId: ALICE, idempotencyKey: KEY })).toEqual({
      allowed: true,
      body: { holdingId: HOLDING_ID, payerPlayerId: ALICE, idempotencyKey: KEY },
    });

    // A null dice total is the same as none at all, and never reaches the body.
    expect(
      checkRentBody({ holdingId: HOLDING_ID, payerPlayerId: ALICE, idempotencyKey: KEY, diceTotal: null }),
    ).toEqual({
      allowed: true,
      body: { holdingId: HOLDING_ID, payerPlayerId: ALICE, idempotencyKey: KEY },
    });

    expect(
      checkRentBody({ holdingId: HOLDING_ID, payerPlayerId: ALICE, idempotencyKey: KEY, diceTotal: 7 }),
    ).toEqual({
      allowed: true,
      body: { holdingId: HOLDING_ID, payerPlayerId: ALICE, idempotencyKey: KEY, diceTotal: 7 },
    });

    for (const bad of [
      null,
      [],
      {},
      { holdingId: HOLDING_ID, payerPlayerId: "nope", idempotencyKey: KEY },
      { holdingId: "nope", payerPlayerId: ALICE, idempotencyKey: KEY },
      { holdingId: HOLDING_ID, payerPlayerId: ALICE },
      { holdingId: HOLDING_ID, payerPlayerId: ALICE, idempotencyKey: "" },
      { holdingId: HOLDING_ID, payerPlayerId: ALICE, idempotencyKey: KEY, diceTotal: 1 },
      { holdingId: HOLDING_ID, payerPlayerId: ALICE, idempotencyKey: KEY, diceTotal: "7" },
    ]) {
      expect(checkRentBody(bad).allowed).toBe(false);
    }
  });

  it("readRentResult accepts a rent the working explains, and nothing else", () => {
    expect(readRentResult(result(), GAME_ID)).toEqual({
      rent: 400,
      working: working(),
      transaction: rentRow(),
    });

    expect(
      readRentResult(
        result({
          rent: 2800,
          working: working({ basis: "utility", ownedInGroup: 1, doubled: false, diceTotal: 7 }),
          transaction: rentRow({ amount: 2800 }),
        }),
        GAME_ID,
      ),
    ).toMatchObject({ rent: 2800, working: { basis: "utility", diceTotal: 7 } });

    for (const bad of [
      null,
      {},
      result({ rent: "400" }),
      result({ rent: 1.5 }),
      result({ rent: 0 }),
      result({ working: null }),
      result({ working: working({ basis: "card" as unknown as RentWorking["basis"], doubled: false }) }),
      result({ working: working({ basis: "street", ownedInGroup: 1, doubled: false, diceTotal: 7 }) }),
      result({ working: working({ basis: "utility", ownedInGroup: 1, doubled: false, diceTotal: null }) }),
      result({ working: working({ basis: "railroad", ownedInGroup: 2, doubled: true, diceTotal: null }) }),
      result({
        working: working({ basis: "railroad", ownedInGroup: 2, doubled: false, diceTotal: null }),
      }),
      result({
        rent: 7000,
        working: working({ basis: "utility", ownedInGroup: 1, doubled: false, diceTotal: 7 }),
        transaction: rentRow({ amount: 7000 }),
      }),
      result({ transaction: rentRow({ kind: "pay_player" }) }),
      result({ transaction: rentRow({ amount: 401 }) }),
      result({ transaction: rentRow({ holding_id: null }) }),
      result({ transaction: rentRow({ from_player_id: null }) }),
      result({ transaction: rentRow({ to_player_id: null }) }),
      result({ transaction: rentRow({ to_player_id: ALICE }) }),
      result({ transaction: rentRow({ game_id: "other game" }) }),
      result({ transaction: [rentRow()] }),
    ]) {
      expect(readRentResult(bad, GAME_ID)).toBeNull();
    }
  });

  it("readRentResult rejects a railroad amount that does not follow the count", () => {
    expect(
      readRentResult(
        {
          rent: 5000,
          working: working({ basis: "railroad", ownedInGroup: 1, doubled: false, diceTotal: null }),
          transaction: rentRow({ amount: 5000 }),
        },
        GAME_ID,
      ),
    ).toBeNull();

    expect(
      readRentResult(
        {
          rent: 2500,
          working: working({ basis: "railroad", ownedInGroup: 1, doubled: false, diceTotal: null }),
          transaction: rentRow({ amount: 2500 }),
        },
        GAME_ID,
      ),
    ).toMatchObject({ rent: 2500 });
  });
});
