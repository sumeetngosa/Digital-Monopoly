import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * P2T-T03: the players routes.
 *
 * Clerk and Supabase are mocked at the seam, as with the games routes, so these
 * tests are about what the handlers decide and send. Two of the rules here live
 * in the database and are deliberately *not* re-implemented in TypeScript — the
 * eight-token trigger and the uniqueness of a name and a token — so what is
 * asserted is that their refusals are surfaced with their own words and §8's
 * codes.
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
        "or",
        "order",
        "limit",
        "insert",
        "update",
        "delete",
        "upsert",
        "in",
        "overrideTypes",
      ]) {
        builder[method] = chain(method);
      }

      builder.then = (resolve: (value: unknown) => unknown) => {
        const queue = results.get(table) ?? [];
        const next = queue.length > 1 ? (queue.shift() as Queued) : (queue[0] as Queued);
        return Promise.resolve(next ?? { data: null, error: null }).then(resolve);
      };

      return builder;
    },
  };

  return { calls, results, client, userId: null as string | null };
});

vi.mock("@clerk/nextjs/server", () => ({
  auth: () =>
    Promise.resolve({ userId: mocks.userId, getToken: () => Promise.resolve("token") }),
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: () => Promise.resolve(mocks.client),
}));

import { POST as addPlayer } from "@/app/api/games/[id]/players/route";
import { DELETE as deletePlayer, PATCH as patchPlayer } from "@/app/api/players/[id]/route";

const GAME_ID = "11111111-1111-1111-1111-111111111111";
const PLAYER_ID = "aaaaaaaa-0000-0000-0000-000000000001";
const USER = "user_a";

const game = { id: GAME_ID, status: "setup", starting_balance: 150000, host_id: USER };

const player = {
  id: PLAYER_ID,
  game_id: GAME_ID,
  name: "Alice",
  token: "top hat",
  colour: "#7CFC9B",
  sort_order: 0,
  starting_balance: 150000,
  status: "active",
  bankrupt_to_player_id: null,
  created_at: "2026-12-13T10:00:00Z",
};

function context(id: string) {
  return { params: Promise.resolve({ id }) };
}

function json(body: unknown): Request {
  return new Request("http://localhost/api", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function queue(table: string, ...results: Queued[]) {
  mocks.results.set(table, results);
}

const NEW_PLAYER = { name: "Alice", token: "top hat", colour: "#7CFC9B" };

beforeEach(() => {
  mocks.calls.length = 0;
  mocks.results.clear();
  mocks.userId = USER;
});

describe("every players route before anything else (§9 rule 17)", () => {
  it("answers 401 with no session, and touches no table", async () => {
    mocks.userId = null;

    const responses = await Promise.all([
      addPlayer(json(NEW_PLAYER), context(GAME_ID)),
      patchPlayer(json({ name: "Alicia" }), context(PLAYER_ID)),
      deletePlayer(new Request("http://localhost/x"), context(PLAYER_ID)),
    ]);

    for (const response of responses) {
      expect(response.status).toBe(401);
      await expect(response.json()).resolves.toMatchObject({
        error: { code: "no_session" },
      });
    }

    expect(mocks.calls).toHaveLength(0);
  });
});

describe("POST /api/games/[id]/players", () => {
  it("adds a player while the game is setup, with the balance the view would report", async () => {
    queue("games", { data: [game], error: null });
    // Seat 0 is taken, so the row the database returns is the new one at seat 1.
    queue(
      "players",
      { data: [{ sort_order: 0 }], error: null },
      { data: [{ ...player, sort_order: 1 }], error: null },
    );

    const response = await addPlayer(json(NEW_PLAYER), context(GAME_ID));
    const body = (await response.json()) as {
      data: { balance: number; is_negative: boolean; sort_order: number };
    };

    expect(response.status).toBe(201);
    // A player created a moment ago has no ledger row, so the view's balance is
    // their starting balance and nothing else.
    expect(body.data).toMatchObject({ balance: 150000, is_negative: false });
    // Seat 0 is taken, so the new card sits at seat 1.
    expect(body.data.sort_order).toBe(1);

    const insert = mocks.calls.find((call) => call.method === "insert");
    const values = insert?.args[0] as Record<string, unknown>;

    // The starting balance is the trigger's to copy from the game (§7), and the
    // seat is the lowest free one — the count itself is the database's rule.
    expect(values).not.toHaveProperty("starting_balance");
    expect(values.game_id).toBe(GAME_ID);
    expect(values.sort_order).toBe(1);
  });

  it("refuses a ninth player with §6.3's words, straight from the database", async () => {
    queue("games", { data: [game], error: null });
    queue(
      "players",
      { data: [], error: null },
      { data: null, error: { code: "P0001", message: "the board has eight tokens" } },
    );

    const response = await addPlayer(json(NEW_PLAYER), context(GAME_ID));

    expect(response.status).toBe(422);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "rule_refused", message: "the board has eight tokens" },
    });
  });

  it("tells a duplicate name and a duplicate token apart, from the database's own refusal", async () => {
    queue("games", { data: [game], error: null });
    queue(
      "players",
      { data: [], error: null },
      {
        data: null,
        error: { code: "23505", message: 'duplicate key value violates unique constraint "players_game_id_name_key"' },
      },
    );

    const duplicateName = await addPlayer(json(NEW_PLAYER), context(GAME_ID));
    expect(duplicateName.status).toBe(409);
    await expect(duplicateName.json()).resolves.toMatchObject({
      error: { code: "conflict", message: expect.stringContaining("already called that") },
    });

    queue("games", { data: [game], error: null });
    queue(
      "players",
      { data: [], error: null },
      {
        data: null,
        error: { code: "23505", message: 'duplicate key value violates unique constraint "players_game_id_token_key"' },
      },
    );

    const duplicateToken = await addPlayer(json({ ...NEW_PLAYER, token: "boot" }), context(GAME_ID));
    expect(duplicateToken.status).toBe(409);
    await expect(duplicateToken.json()).resolves.toMatchObject({
      error: { message: expect.stringContaining("already has that token") },
    });
  });

  it("refuses to add anybody once the game has started, and for a game that is not the caller's", async () => {
    queue("games", { data: [{ ...game, status: "active" }], error: null });

    const started = await addPlayer(json(NEW_PLAYER), context(GAME_ID));
    expect(started.status).toBe(409);
    await expect(started.json()).resolves.toMatchObject({
      error: { code: "conflict", message: expect.stringContaining("before the game starts") },
    });

    queue("games", { data: [], error: null });

    const someoneElses = await addPlayer(json(NEW_PLAYER), context(GAME_ID));
    expect(someoneElses.status).toBe(404);
    await expect(someoneElses.json()).resolves.toMatchObject({
      error: { code: "not_found" },
    });
  });

  it("refuses a body that is not a player, and a malformed game id, without asking the database", async () => {
    for (const bad of [
      { ...NEW_PLAYER, name: "x".repeat(25) },
      { ...NEW_PLAYER, token: "" },
      { ...NEW_PLAYER, colour: "green" },
      { name: "Alice" },
    ]) {
      const response = await addPlayer(json(bad), context(GAME_ID));
      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toMatchObject({
        error: { code: "validation" },
      });
    }

    const malformed = await addPlayer(json(NEW_PLAYER), context("not-a-uuid"));
    expect(malformed.status).toBe(404);

    expect(mocks.calls).toHaveLength(0);
  });
});

describe("PATCH /api/players/[id]", () => {
  it("renames and recolours, returning the balance from the view", async () => {
    queue("players", { data: [player], error: null }, { data: [{ ...player, name: "Alicia" }], error: null });
    queue("games", { data: [game], error: null });
    queue("player_balances", {
      data: [{ player_id: PLAYER_ID, game_id: GAME_ID, balance: 145000, is_negative: false }],
      error: null,
    });

    const response = await patchPlayer(
      json({ name: "Alicia", colour: "#FF6B5A" }),
      context(PLAYER_ID),
    );
    const body = (await response.json()) as { data: { name: string; balance: number } };

    expect(response.status).toBe(200);
    expect(body.data).toMatchObject({ name: "Alicia", balance: 145000 });

    const update = mocks.calls.find((call) => call.method === "update");
    expect(update?.args[0]).toMatchObject({ name: "Alicia", colour: "#FF6B5A" });
  });

  it("refuses a starting balance that is not whole minor units, or is above the ceiling", async () => {
    for (const startingBalance of [1500.5, -1, 100000001, "1500"]) {
      const response = await patchPlayer(json({ startingBalance }), context(PLAYER_ID));

      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toMatchObject({
        error: { code: "validation", message: expect.stringContaining("whole number") },
      });
    }

    // Nothing reached the database: the amount is judged before the row is read.
    expect(mocks.calls).toHaveLength(0);
  });

  it("refuses a starting balance once the game has started (§6.3)", async () => {
    queue("players", { data: [player], error: null });
    queue("games", { data: [{ ...game, status: "active" }], error: null });

    const response = await patchPlayer(json({ startingBalance: 200000 }), context(PLAYER_ID));

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      error: { message: expect.stringContaining("before the game starts") },
    });
  });

  it("refuses every write on an ended game (§9 rule 21)", async () => {
    queue("players", { data: [player], error: null });
    queue("games", { data: [{ ...game, status: "ended" }], error: null });

    const response = await patchPlayer(json({ name: "Alicia" }), context(PLAYER_ID));

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      error: { message: expect.stringContaining("ended") },
    });
  });

  it("answers 404 for a player who is not the caller's, the same as for one that does not exist", async () => {
    queue("players", { data: [], error: null });

    const response = await patchPlayer(json({ name: "Alicia" }), context(PLAYER_ID));

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "not_found" },
    });
  });

  it("refuses a seat outside nought to seven", async () => {
    const response = await patchPlayer(json({ sortOrder: 8 }), context(PLAYER_ID));

    expect(response.status).toBe(400);
    expect(mocks.calls).toHaveLength(0);
  });
});

describe("DELETE /api/players/[id]", () => {
  it("refuses to remove a player who has a ledger", async () => {
    queue("players", { data: [player], error: null });
    queue("games", { data: [game], error: null });
    queue("transactions", { data: null, error: null, count: 1 });

    const response = await deletePlayer(new Request("http://localhost/x"), context(PLAYER_ID));

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "conflict", message: expect.stringContaining("ledger") },
    });

    // The ledger is the record: both ends of a movement count.
    const history = mocks.calls.find((call) => call.method === "or");
    expect(history?.args[0]).toBe(`from_player_id.eq.${PLAYER_ID},to_player_id.eq.${PLAYER_ID}`);
  });

  it("refuses once the game has started, and removes an untouched player with 204", async () => {
    queue("players", { data: [player], error: null });
    queue("games", { data: [{ ...game, status: "active" }], error: null });

    const started = await deletePlayer(new Request("http://localhost/x"), context(PLAYER_ID));
    expect(started.status).toBe(409);

    queue("players", { data: [player], error: null }, { data: null, error: null });
    queue("games", { data: [game], error: null });
    queue("transactions", { data: null, error: null, count: 0 });

    const removed = await deletePlayer(new Request("http://localhost/x"), context(PLAYER_ID));

    expect(removed.status).toBe(204);
    await expect(removed.text()).resolves.toBe("");
  });

  it("answers 404 for a player who is not the caller's", async () => {
    queue("players", { data: [], error: null });

    const response = await deletePlayer(new Request("http://localhost/x"), context(PLAYER_ID));

    expect(response.status).toBe(404);
  });
});
