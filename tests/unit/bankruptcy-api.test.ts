import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * P5B-T01: the bankruptcy route, and the two pure helpers behind it.
 *
 * The operation itself is `bankrupt_player`'s — cash, property and the player's
 * status in one transaction. These tests pin down the wiring: the session and
 * §8's body before any read, the game's host and status before the function is
 * called, the exact RPC arguments with no amount and no property list, the
 * SQLSTATE mapping, and that the jsonb answer is read field by field rather than
 * asserted.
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

import { POST as declareBankruptcy } from "@/app/api/games/[id]/bankruptcy/route";
import {
  BANKRUPTCY_MESSAGES,
  checkBankruptcyBody,
  readBankruptcyOutcome,
} from "@/lib/ledger";

const GAME_ID = "11111111-1111-1111-1111-111111111111";
const PLAYER_ID = "aaaaaaaa-0000-0000-0000-000000000001";
const CREDITOR_ID = "bbbbbbbb-0000-0000-0000-000000000002";
const USER = "user_a";
const KEY = "bankruptcy-attempt-1";
const BATCH_ID = "eeeeeeee-0000-0000-0000-000000000009";

const game = { id: GAME_ID, status: "active" };

const txnRow = (over: Record<string, unknown> = {}) => ({
  id: "eeeeeeee-0000-0000-0000-000000000001",
  game_id: GAME_ID,
  kind: "bankruptcy",
  from_player_id: PLAYER_ID,
  to_player_id: CREDITOR_ID,
  amount: 150000,
  holding_id: null,
  batch_id: BATCH_ID,
  memo: null,
  reverses_transaction_id: null,
  idempotency_key: KEY,
  created_by: USER,
  created_at: "2026-12-15T10:00:00Z",
  ...over,
});

const holdingRow = (over: Record<string, unknown> = {}) => ({
  id: "dddddddd-0000-0000-0000-000000000001",
  game_id: GAME_ID,
  space_id: "us:01",
  owner_player_id: CREDITOR_ID,
  houses: 2,
  mortgaged: false,
  version: 3,
  ...over,
});

const balanceRow = (over: Record<string, unknown> = {}) => ({
  player_id: PLAYER_ID,
  game_id: GAME_ID,
  balance: 0,
  is_negative: false,
  ...over,
});

const answer = (over: Record<string, unknown> = {}) => ({
  transactions: [txnRow()],
  holdings: [holdingRow()],
  balances: [balanceRow()],
  ...over,
});

function body(over: Record<string, unknown> = {}) {
  return new Request("http://localhost/api", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      playerId: PLAYER_ID,
      creditorPlayerId: CREDITOR_ID,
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

const EXPECTED = {
  gameId: GAME_ID,
  playerId: PLAYER_ID,
  creditorPlayerId: CREDITOR_ID,
  idempotencyKey: KEY,
};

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

    const response = await declareBankruptcy(body(), context());

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "no_session" },
    });
    expect(mocks.calls).toHaveLength(0);
    expect(mocks.rpcCalls).toHaveLength(0);
  });

  it("answers 404 for a malformed game id, before any read", async () => {
    const response = await declareBankruptcy(body(), context("not-a-uuid"));

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "not_found" },
    });
    expect(mocks.calls).toHaveLength(0);
    expect(mocks.rpcCalls).toHaveLength(0);
  });

  it("refuses an unreadable body, bad ids, a self-creditor and a bad key", async () => {
    const requests = [
      rawBody("not json"),
      new Request("http://localhost/api", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify([]),
      }),
      body({ playerId: undefined }),
      body({ playerId: "not-a-uuid" }),
      body({ creditorPlayerId: undefined }),
      body({ creditorPlayerId: "not-a-uuid" }),
      body({ creditorPlayerId: PLAYER_ID }),
      body({ idempotencyKey: undefined }),
      body({ idempotencyKey: "   " }),
      body({ idempotencyKey: "k".repeat(201) }),
    ];

    for (const request of requests) {
      const response = await declareBankruptcy(request, context());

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

    const response = await declareBankruptcy(body(), context());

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

      const response = await declareBankruptcy(body(), context());

      expect(response.status).toBe(409);
      await expect(response.json()).resolves.toMatchObject({
        error: { code: "conflict" },
      });
    }

    expect(mocks.rpcCalls).toHaveLength(0);
  });

  it("answers 500 when the game read fails, and never calls the function", async () => {
    queue("games", { data: null, error: { code: "42501" } });

    const response = await declareBankruptcy(body(), context());

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "server_error" },
    });
    expect(mocks.rpcCalls).toHaveLength(0);
  });
});

describe("the bankruptcy is one call to the function, with ids only", () => {
  it("sends the player, the creditor and the key, and answers with the three parts", async () => {
    queue("games", { data: [game], error: null });
    mocks.setRpc({ data: answer(), error: null });
    queue("player_balances", { data: [balanceRow()], error: null });

    // An amount or a property list in the request has nowhere to go: both are
    // the ledger's and the holdings' (§9 rule 4).
    const response = await declareBankruptcy(
      body({ amount: 999999, holdings: [holdingRow()] }),
      context(),
    );
    const payload = (await response.json()) as {
      data: {
        transactions: { kind: string; amount: number; batch_id: string | null }[];
        holdings: { owner_player_id: string | null; houses: number }[];
        balances: { balance: number }[];
      };
    };

    expect(response.status).toBe(200);
    expect(payload.data.transactions).toHaveLength(1);
    expect(payload.data.transactions[0]).toMatchObject({
      kind: "bankruptcy",
      amount: 150000,
    });
    expect(payload.data.holdings).toHaveLength(1);
    // Houses are kept when a player takes the property (§6.9).
    expect(payload.data.holdings[0]).toMatchObject({
      owner_player_id: CREDITOR_ID,
      houses: 2,
    });
    // The balance comes from the view, not from the function's copy.
    expect(payload.data.balances[0]).toMatchObject({ balance: 0 });

    expect(mocks.rpcCalls).toEqual([
      {
        name: "bankrupt_player",
        args: {
          p_game_id: GAME_ID,
          p_player_id: PLAYER_ID,
          p_creditor_player_id: CREDITOR_ID,
          p_idempotency_key: KEY,
        },
      },
    ]);

    // The balances were read from the view for this game.
    expect(
      mocks.calls.some(
        (call) =>
          call.table === "player_balances" &&
          call.method === "eq" &&
          call.args[0] === "game_id" &&
          call.args[1] === GAME_ID,
      ),
    ).toBe(true);

    // The route wrote nothing itself.
    expect(mocks.calls.some((call) => call.method === "insert")).toBe(false);
    expect(mocks.calls.some((call) => call.method === "update")).toBe(false);
    expect(mocks.calls.some((call) => call.table === "transactions")).toBe(false);
  });

  it("sends a null creditor for the bank, and answers with unowned, clear spaces", async () => {
    queue("games", { data: [game], error: null });
    mocks.setRpc({
      data: answer({
        transactions: [txnRow({ to_player_id: null })],
        holdings: [holdingRow({ owner_player_id: null, houses: 0 })],
      }),
      error: null,
    });
    queue("player_balances", { data: [balanceRow()], error: null });

    const response = await declareBankruptcy(
      body({ creditorPlayerId: null }),
      context(),
    );

    expect(response.status).toBe(200);
    expect(mocks.rpcCalls[0].args.p_creditor_player_id).toBeNull();
  });

  it("accepts a bankruptcy that moved no cash", async () => {
    queue("games", { data: [game], error: null });
    mocks.setRpc({
      data: { transactions: [], holdings: [], balances: [] },
      error: null,
    });
    queue("player_balances", { data: [balanceRow({ balance: -5000, is_negative: true })] , error: null });

    const response = await declareBankruptcy(
      body({ creditorPlayerId: null }),
      context(),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      data: { transactions: [], holdings: [] },
    });
  });

  it("maps the function's refusals to §8's codes", async () => {
    queue("games", { data: [game], error: null });

    for (const [error, status, code] of [
      [{ code: "22023", message: "bankruptcy needs the player going out" }, 400, "validation"],
      [{ code: "42501", message: "that game belongs to another banker" }, 404, "not_found"],
      [{ code: "P0002", message: "no such game" }, 404, "not_found"],
      [{ code: "55000", message: "the game is not active" }, 409, "conflict"],
      [{ code: "23505", message: "duplicate key value" }, 409, "conflict"],
      [
        { code: "P0001", message: "that player is not at this table, or is already out" },
        422,
        "rule_refused",
      ],
    ] as const) {
      mocks.setRpc({ data: null, error });

      const response = await declareBankruptcy(body(), context());

      expect(response.status, String(error.code)).toBe(status);
      await expect(response.json()).resolves.toMatchObject({ error: { code } });
    }
  });

  it("does not dress a database failure as a client error", async () => {
    queue("games", { data: [game], error: null });
    mocks.setRpc({ data: null, error: { code: "42P01", message: "undefined_table" } });

    const response = await declareBankruptcy(body(), context());

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "server_error" },
    });
  });

  it("refuses an answer that does not describe this bankruptcy", async () => {
    for (const data of [
      null,
      {},
      answer({ transactions: null }),
      answer({ transactions: [txnRow({ kind: "pay_player" })] }),
      answer({ transactions: [txnRow({ game_id: "other game" })] }),
      answer({ transactions: [txnRow({ amount: 0 })] }),
      answer({ transactions: [txnRow({ batch_id: null })] }),
      answer({ transactions: [txnRow({ idempotency_key: "another key" })] }),
      answer({ transactions: [txnRow({ from_player_id: PLAYER_ID, to_player_id: PLAYER_ID })] }),
      answer({ transactions: [txnRow({ from_player_id: CREDITOR_ID, to_player_id: CREDITOR_ID })] }),
      answer({ transactions: [txnRow({ to_player_id: null })] }),
      answer({ transactions: [txnRow({ from_player_id: null })] }),
      answer({ transactions: [txnRow({ from_player_id: "cccccccc-0000-0000-0000-000000000003" })] }),
      answer({ holdings: null }),
      answer({ holdings: [holdingRow({ game_id: "other game" })] }),
      answer({ holdings: [holdingRow({ owner_player_id: null })] }),
      answer({ holdings: [holdingRow({ houses: "2" })] }),
    ]) {
      mocks.results.clear();
      queue("games", { data: [game], error: null });
      mocks.setRpc({ data, error: null });

      const response = await declareBankruptcy(body(), context());

      expect(response.status).toBe(500);
      await expect(response.json()).resolves.toMatchObject({
        error: { code: "server_error" },
      });
    }
  });

  it("answers 500 when the balances read fails, after the write landed", async () => {
    queue("games", { data: [game], error: null });
    mocks.setRpc({ data: answer(), error: null });
    queue("player_balances", { data: null, error: { code: "42501" } });

    const response = await declareBankruptcy(body(), context());

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "server_error" },
    });
  });
});

describe("the two pure helpers", () => {
  it("checkBankruptcyBody accepts a player creditor and the bank, and nothing else", () => {
    expect(checkBankruptcyBody({ playerId: PLAYER_ID, creditorPlayerId: CREDITOR_ID, idempotencyKey: KEY })).toEqual({
      allowed: true,
      body: { playerId: PLAYER_ID, creditorPlayerId: CREDITOR_ID, idempotencyKey: KEY },
    });

    expect(checkBankruptcyBody({ playerId: PLAYER_ID, creditorPlayerId: null, idempotencyKey: KEY })).toEqual({
      allowed: true,
      body: { playerId: PLAYER_ID, creditorPlayerId: null, idempotencyKey: KEY },
    });

    for (const bad of [
      null,
      [],
      {},
      { playerId: PLAYER_ID, idempotencyKey: KEY },
      { playerId: PLAYER_ID, creditorPlayerId: "nope", idempotencyKey: KEY },
      { playerId: PLAYER_ID, creditorPlayerId: PLAYER_ID, idempotencyKey: KEY },
      { playerId: "nope", creditorPlayerId: null, idempotencyKey: KEY },
      { playerId: PLAYER_ID, creditorPlayerId: null },
      { playerId: PLAYER_ID, creditorPlayerId: null, idempotencyKey: "" },
      { playerId: PLAYER_ID, creditorPlayerId: null, idempotencyKey: "k".repeat(201) },
    ]) {
      expect(checkBankruptcyBody(bad).allowed).toBe(false);
    }
  });

  it("readBankruptcyOutcome accepts the batch and the moved property, and nothing else", () => {
    expect(readBankruptcyOutcome(answer(), EXPECTED)).toEqual({
      transactions: [txnRow()],
      holdings: [holdingRow()],
    });

    // A negative balance absorbed by the creditor: the row points the other way.
    expect(
      readBankruptcyOutcome(
        answer({
          transactions: [
            txnRow({ from_player_id: CREDITOR_ID, to_player_id: PLAYER_ID, amount: 5000 }),
          ],
        }),
        EXPECTED,
      ),
    ).toMatchObject({ transactions: [{ from_player_id: CREDITOR_ID }] });

    // The bank: no second end, unowned property and no houses.
    expect(
      readBankruptcyOutcome(
        answer({
          transactions: [txnRow({ to_player_id: null })],
          holdings: [holdingRow({ owner_player_id: null, houses: 0 })],
        }),
        { ...EXPECTED, creditorPlayerId: null },
      ),
    ).toMatchObject({ holdings: [{ owner_player_id: null, houses: 0 }] });

    // No cash moved: no rows is a valid outcome, not a broken one.
    expect(
      readBankruptcyOutcome(
        { transactions: [], holdings: [] },
        { ...EXPECTED, creditorPlayerId: null },
      ),
    ).toEqual({ transactions: [], holdings: [] });

    for (const bad of [
      null,
      {},
      answer({ transactions: [txnRow({ kind: "pay_bank" })] }),
      answer({ transactions: [txnRow({ amount: -1 })] }),
      answer({ transactions: [txnRow({ batch_id: null })] }),
      answer({ transactions: [txnRow({ idempotency_key: "another key" })] }),
      answer({ transactions: [txnRow({ to_player_id: PLAYER_ID })] }),
      answer({ transactions: [txnRow({ from_player_id: CREDITOR_ID })] }),
      answer({ transactions: [txnRow({ from_player_id: "cccccccc-0000-0000-0000-000000000003" })] }),
      answer({ transactions: [txnRow({ game_id: "other game" })] }),
      answer({ holdings: [holdingRow({ owner_player_id: null })] }),
      answer({ holdings: [holdingRow({ game_id: "other game" })] }),
      answer({ holdings: "us:01" }),
    ]) {
      expect(readBankruptcyOutcome(bad, EXPECTED)).toBeNull();
    }

    // The bank leaves no houses standing.
    expect(
      readBankruptcyOutcome(
        answer({
          transactions: [txnRow({ to_player_id: null })],
          holdings: [holdingRow({ owner_player_id: null, houses: 2 })],
        }),
        { ...EXPECTED, creditorPlayerId: null },
      ),
    ).toBeNull();
  });

  it("readBankruptcyOutcome refuses two different batches in one answer", () => {
    expect(
      readBankruptcyOutcome(
        answer({
          transactions: [
            txnRow(),
            txnRow({
              id: "eeeeeeee-0000-0000-0000-000000000002",
              batch_id: "another-batch",
            }),
          ],
        }),
        EXPECTED,
      ),
    ).toBeNull();
  });

  it("says so in words for the person at the table", () => {
    expect(BANKRUPTCY_MESSAGES.samePlayer).toContain("creditor");
    expect(BANKRUPTCY_MESSAGES.notFound).toContain("not here");
  });
});
