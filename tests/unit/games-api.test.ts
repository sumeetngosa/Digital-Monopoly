import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * P2T-T01: the games routes.
 *
 * Clerk and the Supabase client are mocked at the seams, so these tests are about
 * the routes' own decisions — the session check, the validation, the status
 * codes, and what the handler *sends* to the database. The RLS half of the
 * security story is proven elsewhere (P1T-T06's probe against staging, and the
 * behavioural harness), and is deliberately not faked here.
 */

type Queued = { data: unknown; error: unknown; count?: number | null };

const mocks = vi.hoisted(() => {
  const calls: { table: string; method: string; args: unknown[] }[] = [];
  const results = new Map<string, Queued[]>();

  const client = {
    from(table: string) {
      const builder: Record<string, unknown> = {};

      const chain =
        (method: string) =>
        (...args: unknown[]) => {
          calls.push({ table, method, args });
          return builder;
        };

      for (const method of [
        "select",
        "eq",
        "order",
        "limit",
        "insert",
        "update",
        "delete",
        "upsert",
        "in",
        "overrideTypes",
        "single",
        "maybeSingle",
      ]) {
        builder[method] = chain(method);
      }

      // A thenable, so `await` on the chain resolves to the queued result.
      builder.then = (resolve: (value: unknown) => unknown) => {
        const queue = results.get(table) ?? [];
        const next = queue.length > 1 ? (queue.shift() as Queued) : (queue[0] as Queued);
        return Promise.resolve(next ?? { data: null, error: null }).then(resolve);
      };

      return builder;
    },
  };

  const rpcCalls: { name: string; args: unknown }[] = [];
  let rpcResult: Queued = { data: null, error: null };

  return {
    calls,
    rpcCalls,
    results,
    client: {
      ...client,
      rpc: (name: string, args: unknown) => {
        rpcCalls.push({ name, args });
        return {
          overrideTypes: () => ({
            then: (resolve: (value: unknown) => unknown) =>
              Promise.resolve(rpcResult).then(resolve),
          }),
          then: (resolve: (value: unknown) => unknown) =>
            Promise.resolve(rpcResult).then(resolve),
        };
      },
    },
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

import { GET as listGames, POST as createGame } from "@/app/api/games/route";
import {
  DELETE as deleteGame,
  GET as getGame,
  PATCH as patchGame,
} from "@/app/api/games/[id]/route";
import { GET as getBoard } from "@/app/api/boards/[set]/route";

const GAME_ID = "11111111-1111-1111-1111-111111111111";
const USER = "user_a";

const game = {
  id: GAME_ID,
  host_id: USER,
  name: "Christmas 2026",
  board_set: "us",
  currency_symbol: "$",
  starting_balance: 150000,
  status: "setup",
  winner_player_id: null,
  created_at: "2026-12-13T10:00:00Z",
  updated_at: "2026-12-13T10:00:00Z",
  ended_at: null,
};

function context(id: string) {
  return { params: Promise.resolve({ id }) };
}

function setContext(set: string) {
  return { params: Promise.resolve({ set }) };
}

function json(body: unknown): Request {
  return new Request("http://localhost/api/games", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function queue(table: string, ...results: Queued[]) {
  mocks.results.set(table, results);
}

beforeEach(() => {
  mocks.calls.length = 0;
  mocks.rpcCalls.length = 0;
  mocks.setRpc({ data: null, error: null });
  mocks.results.clear();
  mocks.userId = USER;
});

describe("every route before anything else (§9 rule 17)", () => {
  it("answers 401 with no session, and touches no table", async () => {
    mocks.userId = null;

    const responses = await Promise.all([
      listGames(),
      createGame(json({ name: "x", boardSet: "us" })),
      getGame(new Request("http://localhost/x"), context(GAME_ID)),
      patchGame(json({ name: "x" }), context(GAME_ID)),
      deleteGame(new Request("http://localhost/x"), context(GAME_ID)),
      getBoard(new Request("http://localhost/x"), setContext("us")),
    ]);

    for (const response of responses) {
      expect(response.status).toBe(401);
      await expect(response.json()).resolves.toMatchObject({
        error: { code: "no_session" },
      });
    }

    // The session is checked *before* the database, not after.
    expect(mocks.calls).toHaveLength(0);
  });
});

describe("POST /api/games", () => {
  it("takes the banker from the session and never from the body", async () => {
    queue("games", { data: [game], error: null });

    const response = await createGame(
      json({ name: "  Christmas 2026  ", boardSet: "us", host_id: "someone_else" }),
    );

    expect(response.status).toBe(201);

    const insert = mocks.calls.find((call) => call.method === "insert");
    const values = insert?.args[0] as Record<string, unknown>;

    expect(values.host_id).toBe(USER);
    expect(values.name).toBe("Christmas 2026");
    expect(values.board_set).toBe("us");
    // The trigger derives the symbol from the board; the route must not set it.
    expect(values).not.toHaveProperty("currency_symbol");
  });

  it("refuses a name that is not one, and a board set that is not one", async () => {
    const tooLong = await createGame(json({ name: "x".repeat(61), boardSet: "us" }));
    expect(tooLong.status).toBe(400);
    await expect(tooLong.json()).resolves.toMatchObject({
      error: { code: "validation" },
    });

    const wrongBoard = await createGame(json({ name: "Christmas 2026", boardSet: "nz" }));
    expect(wrongBoard.status).toBe(400);

    const notJson = await createGame(
      new Request("http://localhost/api/games", { method: "POST", body: "not json" }),
    );
    expect(notJson.status).toBe(400);

    expect(mocks.calls).toHaveLength(0);
  });
});

describe("GET /api/games", () => {
  it("returns the list with a player count and nothing else from the query", async () => {
    queue("games", { data: [{ ...game, players: [{ count: 3 }] }], error: null });

    const response = await listGames();
    const body = (await response.json()) as { data: Record<string, unknown>[] };

    expect(response.status).toBe(200);
    expect(body.data[0]).toMatchObject({ id: GAME_ID, player_count: 3 });
    expect(body.data[0]).not.toHaveProperty("players");
  });

  it("names the relationship in the embed, because two foreign keys run between these tables", async () => {
    // `players.game_id -> games.id` and `games.winner_player_id -> players.id`
    // both connect them, so a bare `players(count)` is ambiguous: PostgREST
    // answers 300 PGRST201 rather than guessing. Reproduced against a real
    // PostgREST, and fixed by naming the relationship the count comes through.
    queue("games", { data: [], error: null });

    await listGames();

    expect(mocks.calls).toContainEqual({
      table: "games",
      method: "select",
      args: ["*, players!players_game_id_fkey(count)"],
    });

    // And specifically *not* the other valid name: `games_winner_player_id_fkey`
    // also returns 200 and counts the game's winner instead — 0 while a game is
    // in progress, 1 once it has finished. Against a real PostgREST on a game
    // with eight players the two answer 8 and 0, so this is the difference
    // between a right number and a plausible wrong one.
    const select = mocks.calls.find((call) => call.method === "select");
    expect(select?.args[0]).not.toContain("games_winner_player_id_fkey");
  });

  it("scopes the query to the caller's own games", async () => {
    queue("games", { data: [], error: null });

    await listGames();

    expect(mocks.calls).toContainEqual({
      table: "games",
      method: "eq",
      args: ["host_id", USER],
    });
  });
});

describe("GET /api/games/[id]", () => {
  it("answers 404 for an id that is not one, without asking the database", async () => {
    const response = await getGame(new Request("http://localhost/x"), context("nope"));

    expect(response.status).toBe(404);
    expect(mocks.calls).toHaveLength(0);
  });

  it("answers 404 for a game that is not the caller's", async () => {
    queue("games", { data: [], error: null });

    const response = await getGame(new Request("http://localhost/x"), context(GAME_ID));

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "not_found" },
    });
  });

  it("returns the table: players with balances from the view, holdings by position", async () => {
    queue(
      "games",
      { data: [game], error: null },
      { data: [], error: null },
    );
    queue("players", {
      data: [
        { id: "p1", game_id: GAME_ID, name: "Alice", sort_order: 0, starting_balance: 150000 },
      ],
      error: null,
    });
    queue("player_balances", {
      data: [{ player_id: "p1", game_id: GAME_ID, balance: 145000, is_negative: false }],
      error: null,
    });
    queue("holdings", {
      data: [
        { id: "h2", game_id: GAME_ID, space_id: "us:39", space: { space_index: 39 } },
        { id: "h1", game_id: GAME_ID, space_id: "us:01", space: { space_index: 1 } },
      ],
      error: null,
    });
    queue("transactions", { data: [{ id: "t1" }], error: null });

    const response = await getGame(new Request("http://localhost/x"), context(GAME_ID));
    const body = (await response.json()) as {
      data: {
        players: { balance: number; is_negative: boolean }[];
        holdings: { space: { space_index: number } }[];
        transactions: unknown[];
      };
    };

    expect(response.status).toBe(200);
    // The balance is the view's, not `starting_balance`.
    expect(body.data.players[0]).toMatchObject({ balance: 145000, is_negative: false });
    expect(body.data.holdings.map((h) => h.space.space_index)).toEqual([1, 39]);
    expect(body.data.transactions).toHaveLength(1);

    // The last 50 ledger rows, newest first.
    expect(mocks.calls).toContainEqual({
      table: "transactions",
      method: "limit",
      args: [50],
    });
  });
});

describe("PATCH /api/games/[id]", () => {
  it("refuses to end a game that never started", async () => {
    queue("games", { data: [game], error: null });

    const response = await patchGame(json({ status: "ended" }), context(GAME_ID));

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "conflict", message: expect.stringContaining("not started") },
    });
  });

  it("refuses every write on an ended game, with the message saying why", async () => {
    queue("games", { data: [{ ...game, status: "ended" }], error: null });

    const response = await patchGame(json({ name: "Afterwards" }), context(GAME_ID));
    const body = (await response.json()) as { error: { message: string } };

    expect(response.status).toBe(409);
    expect(body.error.message).toContain("ended");
  });

  it("starting goes through the function, which owns the status and the property together", async () => {
    // P3T-T05: seeding the holdings from here was refused every time, because a
    // holding may be written only while the game is active (§7) and the game was
    // still in setup. `public.start_game` does both in one transaction (§9 rule
    // 11), and the route reads the game back afterwards.
    queue(
      "games",
      { data: [game], error: null },
      { data: [{ ...game, status: "active" }], error: null },
    );

    const response = await patchGame(json({ status: "active" }), context(GAME_ID));
    const payload = (await response.json()) as { data: { status: string } };

    expect(response.status).toBe(200);
    expect(payload.data.status).toBe("active");

    expect(mocks.rpcCalls).toHaveLength(1);
    expect(mocks.rpcCalls[0]).toEqual({ name: "start_game", args: { p_game_id: GAME_ID } });

    // Not one holding written from here, and no board read: the function's job.
    expect(mocks.calls.some((call) => call.table === "holdings")).toBe(false);
    expect(mocks.calls.some((call) => call.table === "board_spaces")).toBe(false);
  });

  it("a start the function refuses is answered as a conflict, not a 500", async () => {
    queue("games", { data: [game], error: null });
    mocks.setRpc({ data: null, error: { code: "55000", message: "the game is not in setup" } });

    const response = await patchGame(json({ status: "active" }), context(GAME_ID));

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "conflict" },
    });
  });
});

describe("DELETE /api/games/[id]", () => {
  it("is refused once the game has a ledger", async () => {
    queue("games", { data: [{ id: GAME_ID }], error: null });
    queue("transactions", { data: null, error: null, count: 2 });

    const response = await deleteGame(new Request("http://localhost/x"), context(GAME_ID));

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "conflict" },
    });
  });

  it("answers 204 with no body when the game is empty", async () => {
    queue("games", { data: [{ id: GAME_ID }], error: null }, { data: null, error: null });
    queue("transactions", { data: null, error: null, count: 0 });

    const response = await deleteGame(new Request("http://localhost/x"), context(GAME_ID));

    expect(response.status).toBe(204);
    await expect(response.text()).resolves.toBe("");
  });
});

describe("GET /api/boards/[set]", () => {
  it("answers 404 for a set that is not one of the two", async () => {
    const response = await getBoard(new Request("http://localhost/x"), setContext("eu"));

    expect(response.status).toBe(404);
    expect(mocks.calls).toHaveLength(0);
  });

  it("returns the 40 spaces of the set, in board order", async () => {
    queue("board_spaces", { data: [{ id: "us:01", space_index: 1 }], error: null });

    const response = await getBoard(new Request("http://localhost/x"), setContext("us"));

    expect(response.status).toBe(200);
    expect(mocks.calls).toContainEqual({
      table: "board_spaces",
      method: "eq",
      args: ["board_set", "us"],
    });
    expect(mocks.calls).toContainEqual({
      table: "board_spaces",
      method: "order",
      args: ["space_index", { ascending: true }],
    });
  });
});
