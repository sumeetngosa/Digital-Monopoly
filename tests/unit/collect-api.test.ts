import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * P3T-T03: the collect route.
 *
 * The batch is the function's, and so are the idempotency keys — the route sends
 * one key and derives nothing. What these tests pin down is the wiring: that one
 * bad amount stops the whole batch *before* the function is called, that the
 * route never writes a row itself, and that the answer carries what §8 promises.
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

import { POST as collect } from "@/app/api/games/[id]/collect/route";

const GAME_ID = "11111111-1111-1111-1111-111111111111";
const ALICE = "aaaaaaaa-0000-0000-0000-000000000001";
const BOB = "aaaaaaaa-0000-0000-0000-000000000002";
const PRIYA = "aaaaaaaa-0000-0000-0000-000000000003";
const CAROL = "aaaaaaaa-0000-0000-0000-000000000004";
const USER = "user_a";

const game = { id: GAME_ID, status: "active" };
const player = (id: string, name: string, status = "active") => ({
  id,
  game_id: GAME_ID,
  name,
  status,
});

const players = [
  player(ALICE, "Alice"),
  player(BOB, "Bob"),
  player(PRIYA, "Priya"),
  player(CAROL, "Carol"),
];

const batchRow = (id: string, from: string, amount: number) => ({
  id,
  game_id: GAME_ID,
  kind: "collect",
  from_player_id: from,
  to_player_id: ALICE,
  amount,
  holding_id: null,
  batch_id: "bbbbbbbb-0000-0000-0000-000000000001",
  memo: null,
  reverses_transaction_id: null,
  idempotency_key: `key-1:${from}`,
  created_by: USER,
  created_at: "2026-12-13T10:00:00Z",
});

const threePayers = [
  { playerId: BOB, amount: 1000 },
  { playerId: PRIYA, amount: 2000 },
  { playerId: CAROL, amount: 500 },
];

function body(over: Record<string, unknown> = {}) {
  return new Request("http://localhost/api", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      collectorPlayerId: ALICE,
      payers: threePayers,
      idempotencyKey: "key-1",
      ...over,
    }),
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

describe("the session and the validation come first (§9 rule 17)", () => {
  it("answers 401 with no session, and touches nothing", async () => {
    mocks.userId = null;

    const response = await collect(body(), context());

    expect(response.status).toBe(401);
    expect(mocks.calls).toHaveLength(0);
    expect(mocks.rpcCalls).toHaveLength(0);
  });

  it("refuses a collect with no payers, a broken payer, or a missing key", async () => {
    for (const bad of [
      { payers: [] },
      { payers: [{ playerId: "not-a-uuid", amount: 1000 }] },
      { payers: [{ playerId: BOB, amount: 1000 }, { amount: 500 }] },
      { idempotencyKey: "  " },
      { collectorPlayerId: "nope" },
    ]) {
      const response = await collect(body(bad), context());

      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toMatchObject({
        error: { code: "validation" },
      });
    }

    expect(mocks.calls).toHaveLength(0);
    expect(mocks.rpcCalls).toHaveLength(0);
  });

  it("refuses the whole batch for one bad amount, and writes nothing", async () => {
    // The third payer's amount is a fraction: the good two must not be written.
    const response = await collect(
      body({
        payers: [
          { playerId: BOB, amount: 1000 },
          { playerId: PRIYA, amount: 2000 },
          { playerId: CAROL, amount: 12.5 },
        ],
      }),
      context(),
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "validation" },
    });

    // Nothing reached the function, and nothing was inserted anywhere.
    expect(mocks.rpcCalls).toHaveLength(0);
    expect(mocks.calls).toHaveLength(0);
  });
});

describe("the game has to be the caller's and active", () => {
  it("answers 404 for a game that is not theirs, and for a malformed id", async () => {
    queue("games", { data: [], error: null });

    const notTheirs = await collect(body(), context());
    expect(notTheirs.status).toBe(404);
    await expect(notTheirs.json()).resolves.toMatchObject({
      error: { code: "not_found" },
    });

    const malformed = await collect(body(), context("not-a-uuid"));
    expect(malformed.status).toBe(404);
    expect(mocks.rpcCalls).toHaveLength(0);
  });

  it("refuses a game that has not started", async () => {
    queue("games", { data: [{ ...game, status: "setup" }], error: null });

    const response = await collect(body(), context());

    expect(response.status).toBe(409);
    expect(mocks.rpcCalls).toHaveLength(0);
  });
});

describe("the batch itself", () => {
  it("sends one key and the validated payers, and never writes a row", async () => {
    queue("games", { data: [game], error: null });
    queue("players", { data: players, error: null });
    queue("player_balances", {
      data: [{ player_id: ALICE, game_id: GAME_ID, balance: 153500, is_negative: false }],
      error: null,
    });
    mocks.setRpc({
      data: {
        transactions: [
          batchRow("t1", BOB, 1000),
          batchRow("t2", PRIYA, 2000),
          batchRow("t3", CAROL, 500),
        ],
        balances: [],
      },
      error: null,
    });

    const response = await collect(body(), context());
    const payload = (await response.json()) as {
      data: { transactions: { batch_id: string }[]; balances: unknown[] };
    };

    expect(response.status).toBe(200);
    expect(payload.data.transactions).toHaveLength(3);
    // One batch id across the three rows: one action, one batch.
    expect(new Set(payload.data.transactions.map((row) => row.batch_id)).size).toBe(1);
    expect(payload.data.balances).toHaveLength(1);

    expect(mocks.rpcCalls).toHaveLength(1);
    expect(mocks.rpcCalls[0]?.name).toBe("collect_from_players");
    expect(mocks.rpcCalls[0]?.args).toMatchObject({
      p_game_id: GAME_ID,
      p_collector_player_id: ALICE,
      p_payers: threePayers,
      // The single key the client sent. The function derives each row's key from
      // it; a second derivation here would collide with that one.
      p_idempotency_key: "key-1",
    });

    // Not one row written from the route, and no key derived: the batch is the
    // function's, all of it.
    expect(mocks.calls.some((call) => call.method === "insert")).toBe(false);
    expect(mocks.calls.some((call) => call.table === "transactions")).toBe(false);
  });

  it("returns the batch the function already had when the key repeats", async () => {
    queue("games", { data: [game], error: null });
    queue("players", { data: players, error: null });
    queue("player_balances", { data: [], error: null });
    // What the function answers on a repeat: the rows it wrote the first time.
    mocks.setRpc({
      data: { transactions: [batchRow("t1", BOB, 1000), batchRow("t2", PRIYA, 2000)], balances: [] },
      error: null,
    });

    const response = await collect(body(), context());
    const payload = (await response.json()) as { data: { transactions: unknown[] } };

    expect(response.status).toBe(200);
    expect(payload.data.transactions).toHaveLength(2);
    expect(mocks.rpcCalls).toHaveLength(1);
  });

  it("refuses a collect the function refuses, as a rule refusal rather than a 500", async () => {
    queue("games", { data: [game], error: null });
    queue("players", { data: players, error: null });
    mocks.setRpc({
      data: null,
      error: { code: "P0001", message: "a player appears twice in one collect" },
    });

    const response = await collect(body(), context());

    expect(response.status).toBe(422);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "rule_refused", message: expect.stringContaining("twice") },
    });
  });

  it("refuses a player collecting from themselves, before the function is called", async () => {
    queue("games", { data: [game], error: null });
    queue("players", { data: players, error: null });

    const response = await collect(
      body({ payers: [{ playerId: ALICE, amount: 1000 }, { playerId: BOB, amount: 500 }] }),
      context(),
    );

    expect(response.status).toBe(422);
    await expect(response.json()).resolves.toMatchObject({
      error: { message: expect.stringContaining("cannot also be paying") },
    });
    expect(mocks.rpcCalls).toHaveLength(0);
  });
});
