import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * P5B-T02: the reverse route, and the two pure helpers behind it.
 *
 * The reversal is `reverse_transaction`'s — the opposite row, once, a whole
 * batch at a time. These tests pin down the wiring: the session and §8's body
 * before any read, the exact RPC arguments, the SQLSTATE mapping, and that the
 * jsonb answer is read field by field rather than asserted.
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

import { POST as reverse } from "@/app/api/transactions/[id]/reverse/route";
import { checkReverseBody, readReverseResult } from "@/lib/ledger";

const GAME_ID = "11111111-1111-1111-1111-111111111111";
const TX_ID = "eeeeeeee-0000-0000-0000-000000000001";
const OTHER_TX = "eeeeeeee-0000-0000-0000-000000000002";
const ALICE = "aaaaaaaa-0000-0000-0000-000000000001";
const BOB = "bbbbbbbb-0000-0000-0000-000000000002";
const USER = "user_a";
const KEY = "reverse-attempt-1";
const BATCH_ID = "dddddddd-0000-0000-0000-000000000009";

const reversalRow = (over: Record<string, unknown> = {}) => ({
  id: "ffffffff-0000-0000-0000-000000000001",
  game_id: GAME_ID,
  kind: "reversal",
  from_player_id: BOB,
  to_player_id: ALICE,
  amount: 5000,
  holding_id: null,
  batch_id: BATCH_ID,
  memo: null,
  reverses_transaction_id: TX_ID,
  idempotency_key: `${KEY}:${TX_ID}`,
  created_by: USER,
  created_at: "2026-12-15T11:00:00Z",
  ...over,
});

const balanceRow = (over: Record<string, unknown> = {}) => ({
  player_id: ALICE,
  game_id: GAME_ID,
  balance: 150000,
  is_negative: false,
  ...over,
});

const answer = (over: Record<string, unknown> = {}) => ({
  transactions: [reversalRow()],
  balances: [balanceRow()],
  ...over,
});

function body(over: Record<string, unknown> = {}) {
  return new Request("http://localhost/api", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ idempotencyKey: KEY, ...over }),
  });
}

function rawBody(text: string) {
  return new Request("http://localhost/api", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: text,
  });
}

function context(id = TX_ID) {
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

    const response = await reverse(body(), context());

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "no_session" },
    });
    expect(mocks.calls).toHaveLength(0);
    expect(mocks.rpcCalls).toHaveLength(0);
  });

  it("answers 404 for a malformed transaction id, before any read", async () => {
    const response = await reverse(body(), context("not-a-uuid"));

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "not_found" },
    });
    expect(mocks.calls).toHaveLength(0);
    expect(mocks.rpcCalls).toHaveLength(0);
  });

  it("refuses an unreadable body and a missing, blank or over-long key", async () => {
    const requests = [
      rawBody("not json"),
      new Request("http://localhost/api", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify([]),
      }),
      body({ idempotencyKey: undefined }),
      body({ idempotencyKey: "   " }),
      body({ idempotencyKey: "k".repeat(201) }),
    ];

    for (const request of requests) {
      const response = await reverse(request, context());

      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toMatchObject({
        error: { code: "validation" },
      });
    }

    expect(mocks.calls).toHaveLength(0);
    expect(mocks.rpcCalls).toHaveLength(0);
  });
});

describe("a reversal is one call to the function, with no amount in it", () => {
  it("sends the entry and the key, and answers with the rows and the view's balances", async () => {
    mocks.setRpc({ data: answer(), error: null });
    queue("player_balances", { data: [balanceRow()], error: null });

    // An amount in the request has nowhere to go: the opposite is the row's.
    const response = await reverse(body({ amount: 999999 }), context());
    const payload = (await response.json()) as {
      data: {
        transactions: {
          kind: string;
          amount: number;
          from_player_id: string;
          to_player_id: string;
          reverses_transaction_id: string;
        }[];
        balances: { balance: number }[];
      };
    };

    expect(response.status).toBe(200);
    expect(payload.data.transactions).toHaveLength(1);
    expect(payload.data.transactions[0]).toMatchObject({
      kind: "reversal",
      amount: 5000,
      from_player_id: BOB,
      to_player_id: ALICE,
      reverses_transaction_id: TX_ID,
    });
    expect(payload.data.balances[0]).toMatchObject({ balance: 150000 });

    expect(mocks.rpcCalls).toEqual([
      {
        name: "reverse_transaction",
        args: { p_transaction_id: TX_ID, p_idempotency_key: KEY },
      },
    ]);

    // The balances were read from the view for the game the rows belong to.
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

  it("accepts a batch reversal and answers with every row", async () => {
    mocks.setRpc({
      data: answer({
        transactions: [
          reversalRow(),
          reversalRow({
            id: "ffffffff-0000-0000-0000-000000000002",
            reverses_transaction_id: OTHER_TX,
            idempotency_key: `${KEY}:${OTHER_TX}`,
          }),
        ],
      }),
      error: null,
    });
    queue("player_balances", { data: [balanceRow(), balanceRow({ player_id: BOB })], error: null });

    const response = await reverse(body(), context());
    const payload = (await response.json()) as {
      data: { transactions: unknown[] };
    };

    expect(response.status).toBe(200);
    expect(payload.data.transactions).toHaveLength(2);
  });

  it("maps the function's refusals to §8's codes", async () => {
    for (const [error, status, code] of [
      [{ code: "22023", message: "a reversal needs the entry it corrects" }, 400, "validation"],
      [{ code: "42501", message: "that game belongs to another banker" }, 404, "not_found"],
      [{ code: "P0002", message: "no such transaction" }, 404, "not_found"],
      [{ code: "55000", message: "the game is not active" }, 409, "conflict"],
      [{ code: "23505", message: "That entry has already been reversed." }, 409, "conflict"],
      [
        { code: "P0001", message: "A correction cannot itself be corrected." },
        422,
        "rule_refused",
      ],
    ] as const) {
      mocks.setRpc({ data: null, error });

      const response = await reverse(body(), context());

      expect(response.status, String(error.code)).toBe(status);
      await expect(response.json()).resolves.toMatchObject({ error: { code } });
    }
  });

  it("does not dress a database failure as a client error", async () => {
    mocks.setRpc({ data: null, error: { code: "42P01", message: "undefined_table" } });

    const response = await reverse(body(), context());

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "server_error" },
    });
  });

  it("refuses an answer that does not describe this reversal", async () => {
    for (const data of [
      null,
      {},
      answer({ transactions: [] }),
      answer({ transactions: null }),
      answer({ transactions: [reversalRow({ kind: "pay_player" })] }),
      answer({ transactions: [reversalRow({ amount: 0 })] }),
      answer({ transactions: [reversalRow({ batch_id: null })] }),
      answer({ transactions: [reversalRow({ reverses_transaction_id: null })] }),
      answer({ transactions: [reversalRow({ reverses_transaction_id: OTHER_TX })] }),
      answer({
        transactions: [
          reversalRow(),
          reversalRow({
            id: "ffffffff-0000-0000-0000-000000000002",
            batch_id: "another-batch",
            reverses_transaction_id: OTHER_TX,
          }),
        ],
      }),
      answer({
        transactions: [
          reversalRow(),
          reversalRow({ id: "ffffffff-0000-0000-0000-000000000002" }),
        ],
      }),
    ]) {
      mocks.results.clear();
      mocks.setRpc({ data, error: null });

      const response = await reverse(body(), context());

      expect(response.status).toBe(500);
      await expect(response.json()).resolves.toMatchObject({
        error: { code: "server_error" },
      });
    }
  });

  it("answers 500 when the balances read fails, after the write landed", async () => {
    mocks.setRpc({ data: answer(), error: null });
    queue("player_balances", { data: null, error: { code: "42501" } });

    const response = await reverse(body(), context());

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "server_error" },
    });
  });
});

describe("the two pure helpers", () => {
  it("checkReverseBody accepts exactly `{ idempotencyKey }`", () => {
    expect(checkReverseBody({ idempotencyKey: KEY })).toEqual({
      allowed: true,
      body: { idempotencyKey: KEY },
    });

    for (const bad of [
      null,
      [],
      {},
      { idempotencyKey: "" },
      { idempotencyKey: 1 },
      { idempotencyKey: "k".repeat(201) },
    ]) {
      expect(checkReverseBody(bad).allowed).toBe(false);
    }
  });

  it("readReverseResult accepts a single reversal or a whole batch", () => {
    expect(readReverseResult(answer(), TX_ID)).toEqual([reversalRow()]);

    // The named row may be anywhere in the batch; all rows share one new batch.
    expect(
      readReverseResult(
        answer({
          transactions: [
            reversalRow({
              id: "ffffffff-0000-0000-0000-000000000002",
              reverses_transaction_id: OTHER_TX,
            }),
            reversalRow(),
          ],
        }),
        TX_ID,
      ),
    ).toHaveLength(2);

    for (const bad of [
      null,
      {},
      answer({ transactions: [] }),
      answer({ transactions: [reversalRow({ kind: "pay_bank" })] }),
      answer({ transactions: [reversalRow({ amount: -1 })] }),
      answer({ transactions: [reversalRow({ batch_id: null })] }),
      answer({ transactions: [reversalRow({ reverses_transaction_id: null })] }),
      answer({ transactions: [reversalRow({ reverses_transaction_id: OTHER_TX })] }),
      answer({
        transactions: [
          reversalRow(),
          reversalRow({
            id: "ffffffff-0000-0000-0000-000000000002",
            batch_id: "another-batch",
            reverses_transaction_id: OTHER_TX,
          }),
        ],
      }),
      answer({
        transactions: [
          reversalRow(),
          reversalRow({ id: "ffffffff-0000-0000-0000-000000000002" }),
        ],
      }),
    ]) {
      expect(readReverseResult(bad, TX_ID)).toBeNull();
    }
  });
});
