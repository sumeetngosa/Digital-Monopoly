import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * P3T-T01: the transactions route.
 *
 * Clerk and Supabase are mocked at the seam, so the assertions are about what the
 * handler decides and sends — which end each kind writes, that a two-sided
 * payment goes through the RPC rather than an insert, and that a repeat with the
 * same key writes nothing at all.
 */

type Queued = { data: unknown; error: unknown; count?: number | null };

const mocks = vi.hoisted(() => {
  const calls: { table: string; method: string; args: unknown[] }[] = [];
  const rpcCalls: { name: string; args: unknown }[] = [];
  const results = new Map<string, Queued[]>();
  let rpcResult: Queued = { data: null, error: null };

  const builder = (table: string) => {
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
      "or",
      "order",
      "limit",
      "insert",
      "update",
      "delete",
      "upsert",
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
  };

  const client = {
    from: (table: string) => builder(table),
    rpc: (name: string, args: unknown) => {
      rpcCalls.push({ name, args });
      const thenable = {
        then: (resolve: (value: unknown) => unknown) =>
          Promise.resolve(rpcResult).then(resolve),
      };
      return thenable;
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

import { POST as writeMovement } from "@/app/api/games/[id]/transactions/route";

const GAME_ID = "11111111-1111-1111-1111-111111111111";
const ALICE = "aaaaaaaa-0000-0000-0000-000000000001";
const BOB = "aaaaaaaa-0000-0000-0000-000000000002";
const USER = "user_a";

const game = { id: GAME_ID, status: "active" };

const row = {
  id: "t1",
  game_id: GAME_ID,
  kind: "pay_bank",
  from_player_id: ALICE,
  to_player_id: null,
  amount: 5000,
  holding_id: null,
  batch_id: null,
  memo: null,
  reverses_transaction_id: null,
  idempotency_key: "key-1",
  created_by: USER,
  created_at: "2026-12-13T10:00:00Z",
};

const alice = {
  id: ALICE,
  game_id: GAME_ID,
  name: "Alice",
  status: "active",
};
const bob = { ...alice, id: BOB, name: "Bob" };

function body(over: Record<string, unknown> = {}) {
  return new Request("http://localhost/api", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      kind: "pay_bank",
      fromPlayerId: ALICE,
      amount: 5000,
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
  it("answers 401 with no session, and touches no table", async () => {
    mocks.userId = null;

    const response = await writeMovement(body(), context());

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "no_session" },
    });
    expect(mocks.calls).toHaveLength(0);
    expect(mocks.rpcCalls).toHaveLength(0);
  });

  it("refuses a kind that is not one of the three, and a missing idempotency key", async () => {
    for (const bad of [{ kind: "collect" }, { kind: "reversal" }, { idempotencyKey: "  " }]) {
      const response = await writeMovement(body(bad), context());

      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toMatchObject({
        error: { code: "validation" },
      });
    }

    expect(mocks.calls).toHaveLength(0);
  });

  it("refuses zero, a negative, a fraction and an amount above the ceiling", async () => {
    for (const amount of [0, -5000, 12.5, 100000001]) {
      const response = await writeMovement(body({ amount }), context());

      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toMatchObject({
        error: { code: "validation" },
      });
    }

    expect(mocks.calls).toHaveLength(0);
  });

  it("answers 404 for a malformed game id, without asking the database", async () => {
    const response = await writeMovement(body(), context("not-a-uuid"));

    expect(response.status).toBe(404);
    expect(mocks.calls).toHaveLength(0);
  });
});

describe("the game has to be the caller's and active", () => {
  it("answers 404 for a game that is not theirs, the same as for one that does not exist", async () => {
    queue("games", { data: [], error: null });

    const response = await writeMovement(body(), context());

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "not_found" },
    });
  });

  it("refuses a game that has not started, and one that has ended", async () => {
    queue("games", { data: [{ ...game, status: "setup" }], error: null });

    const notStarted = await writeMovement(body(), context());
    expect(notStarted.status).toBe(409);
    await expect(notStarted.json()).resolves.toMatchObject({
      error: { code: "conflict" },
    });

    queue("games", { data: [{ ...game, status: "ended" }], error: null });

    const ended = await writeMovement(body(), context());
    expect(ended.status).toBe(409);
    await expect(ended.json()).resolves.toMatchObject({
      error: { message: expect.stringContaining("ended") },
    });
  });
});

describe("one row per movement (§2 steps 7–9)", () => {
  function ready(inserted: unknown) {
    // No repeat, the game is active, the players are at the table, then the write.
    queue("games", { data: [game], error: null });
    queue("transactions", { data: [], error: null }, { data: [inserted], error: null });
    queue("players", { data: [alice, bob], error: null });
    queue("player_balances", {
      data: [{ player_id: ALICE, game_id: GAME_ID, balance: 145000, is_negative: false }],
      error: null,
    });
  }

  it("pay_bank writes the payer and leaves the payee to the bank", async () => {
    ready(row);

    const response = await writeMovement(body({ kind: "pay_bank" }), context());

    expect(response.status).toBe(201);

    const insert = mocks.calls.find((call) => call.method === "insert");
    expect(insert?.args[0]).toMatchObject({
      kind: "pay_bank",
      from_player_id: ALICE,
      to_player_id: null,
      amount: 5000,
      idempotency_key: "key-1",
      created_by: USER,
    });
    // The bank is the absent end, so no second row is written.
    expect(mocks.calls.filter((call) => call.method === "insert")).toHaveLength(1);
  });

  it("pay_in leaves the payer to the bank and writes the payee", async () => {
    ready({ ...row, kind: "pay_in", from_player_id: null, to_player_id: ALICE });

    await writeMovement(body({ kind: "pay_in", fromPlayerId: undefined, toPlayerId: ALICE }), context());

    const insert = mocks.calls.find((call) => call.method === "insert");
    expect(insert?.args[0]).toMatchObject({
      kind: "pay_in",
      from_player_id: null,
      to_player_id: ALICE,
    });
  });

  it("pay_player goes through the RPC, with both ends on one row", async () => {
    queue("games", { data: [game], error: null });
    queue("transactions", { data: [], error: null });
    queue("players", { data: [alice, bob], error: null });
    queue("player_balances", { data: [], error: null });
    mocks.setRpc({
      data: {
        transactions: [
          { ...row, kind: "pay_player", to_player_id: BOB },
        ],
        balances: [{ player_id: ALICE, game_id: GAME_ID, balance: 145000, is_negative: false }],
      },
      error: null,
    });

    const response = await writeMovement(
      body({ kind: "pay_player", fromPlayerId: ALICE, toPlayerId: BOB }),
      context(),
    );

    expect(response.status).toBe(201);
    expect(mocks.rpcCalls).toHaveLength(1);
    expect(mocks.rpcCalls[0]?.name).toBe("pay_player");
    expect(mocks.rpcCalls[0]?.args).toMatchObject({
      p_game_id: GAME_ID,
      p_from_player_id: ALICE,
      p_to_player_id: BOB,
      p_amount: 5000,
      p_idempotency_key: "key-1",
    });
    // Never a direct insert for a two-sided payment: the RPC is the only path
    // that takes the game's lock and writes both ends atomically (§9 rule 11).
    expect(mocks.calls.some((call) => call.method === "insert")).toBe(false);
  });

  it("answers with the balances from the view, not from the write", async () => {
    ready(row);

    const response = await writeMovement(body(), context());
    const payload = (await response.json()) as { data: { balances: unknown[] } };

    expect(payload.data.balances).toHaveLength(1);
    expect(mocks.calls).toContainEqual({
      table: "player_balances",
      method: "eq",
      args: ["game_id", GAME_ID],
    });
  });
});

describe("the double tap (§9 rule 7)", () => {
  it("answers with the first write, writes nothing and does not call the RPC", async () => {
    queue("games", { data: [game], error: null });
    queue("transactions", { data: [row], error: null });
    queue("player_balances", { data: [], error: null });

    const response = await writeMovement(body(), context());
    const payload = (await response.json()) as { data: { transactions: { id: string }[] } };

    expect(response.status).toBe(200);
    expect(payload.data.transactions[0]?.id).toBe("t1");
    expect(mocks.calls.some((call) => call.method === "insert")).toBe(false);
    expect(mocks.rpcCalls).toHaveLength(0);
    // The key is what it looks up, per game.
    expect(mocks.calls).toContainEqual({
      table: "transactions",
      method: "eq",
      args: ["idempotency_key", "key-1"],
    });
  });
});

describe("who may be paid is the game's business, not the body's", () => {
  it("refuses a player who is not at this table", async () => {
    queue("games", { data: [game], error: null });
    queue("transactions", { data: [], error: null });
    queue("players", { data: [alice], error: null });

    const response = await writeMovement(body({ fromPlayerId: BOB }), context());

    expect(response.status).toBe(422);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "rule_refused" },
    });
  });

  it("refuses a player who is out of the game", async () => {
    queue("games", { data: [game], error: null });
    queue("transactions", { data: [], error: null });
    queue("players", { data: [{ ...alice, status: "bankrupt" }], error: null });

    const response = await writeMovement(body(), context());

    expect(response.status).toBe(422);
    await expect(response.json()).resolves.toMatchObject({
      error: { message: expect.stringContaining("out of the game") },
    });
  });
});
