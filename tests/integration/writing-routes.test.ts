import { createHmac } from "node:crypto";

import { createClient as createSupabaseClient } from "@supabase/supabase-js";
import { beforeAll, describe, expect, it, vi } from "vitest";

/**
 * **What this layer is for.** Starting a game could never work: the route seeded
 * the property before marking the game active, and the holdings policy requires
 * the active state. It passed lint, typecheck, the whole unit suite and CI,
 * because those tests mock the Supabase client — so RLS was never exercised.
 *
 * So here the routes run **unmodified** against a real Postgres with the real
 * migrations and RLS, and a real PostgREST in front of it. **The only thing faked
 * is the identity**: Clerk's `auth()` is replaced, because minting a real session
 * needs a browser. Everything downstream of it — the client, the token, the
 * policies, the triggers, the functions — is the real thing.
 *
 * **Every assertion is about what the database did**, read back through a
 * service-role client that bypasses RLS, rather than about what the handler
 * returned. A handler can return `{ data: ... }` about a write the database
 * refused; that is the whole failure mode this layer exists to catch.
 *
 * The mocked route tests in `tests/unit/` are the other half and are not replaced
 * by this: they assert what a handler decides and sends, in milliseconds, with no
 * docker. See the PR for which layer catches what.
 */

const mocks = vi.hoisted(() => ({
  userId: null as string | null,
  token: null as string | null,
}));

vi.mock("@clerk/nextjs/server", () => ({
  auth: () =>
    Promise.resolve({
      userId: mocks.userId,
      getToken: () => Promise.resolve(mocks.token),
    }),
}));

import { POST as createGame } from "@/app/api/games/route";
import { PATCH as patchGame } from "@/app/api/games/[id]/route";
import { POST as addPlayer } from "@/app/api/games/[id]/players/route";
import { POST as writeMovement } from "@/app/api/games/[id]/transactions/route";
import { POST as collect } from "@/app/api/games/[id]/collect/route";

const URL_BASE = process.env.NEXT_PUBLIC_SUPABASE_URL;
const ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const SECRET = process.env.INTEGRATION_JWT_SECRET;

// One game per state, from the fixtures.
const GAME_EMPTY = "11111111-1111-1111-1111-111111111111"; // setup, no players
const GAME_FULL = "33333333-3333-3333-3333-333333333333"; // setup, eight players
const GAME_LIVE = "55555555-5555-5555-5555-555555555555"; // active, eight players
const GAME_B = "22222222-2222-2222-2222-222222222222"; // user_b's, setup
const PLAYER = (seat: number) =>
  `cccccccc-0000-0000-0000-${String(seat).padStart(12, "0")}`;
const ALICE = PLAYER(1);
const BOB = PLAYER(2);
const CAROL = "bbbbbbbb-0000-0000-0000-000000000001";

/** The service-role client: the layer's view of what actually happened. */
const inspector = createSupabaseClient(URL_BASE ?? "", SERVICE_KEY ?? "", {
  auth: { persistSession: false, autoRefreshToken: false },
});

/** The two bankers the fixtures create, and a third for the refusal cases. */
function signInAs(userId: string, sub = userId) {
  mocks.userId = userId;
  mocks.token = mintToken(sub);
}

function signOut() {
  mocks.userId = null;
  mocks.token = null;
}

/** An HS256 JWT with the local PostgREST's own secret. A stand-in for Clerk's. */
function mintToken(sub: string, role = "authenticated"): string {
  if (!SECRET) throw new Error("INTEGRATION_JWT_SECRET is not set");

  const b64 = (value: object) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  const header = b64({ alg: "HS256", typ: "JWT" });
  const now = Math.floor(Date.now() / 1000);
  const payload = b64({ role, sub, iat: now, exp: now + 3600 });

  const signature = createHmac("sha256", SECRET)
    .update(`${header}.${payload}`)
    .digest("base64url");

  return `${header}.${payload}.${signature}`;
}

function json(body: unknown): Request {
  return new Request("http://localhost/api", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function context(id: string) {
  return { params: Promise.resolve({ id }) };
}

/** Every holding of a game, straight from the table. */
async function holdingsOf(gameId: string) {
  const { data } = await inspector
    .from("holdings")
    .select("space_id, owner_player_id, houses, mortgaged")
    .eq("game_id", gameId);

  return data ?? [];
}

async function ledgerOf(gameId: string) {
  const { data } = await inspector
    .from("transactions")
    .select("*")
    .eq("game_id", gameId)
    .order("created_at", { ascending: true });

  return data ?? [];
}

async function balanceOf(playerId: string) {
  const { data } = await inspector
    .from("player_balances")
    .select("balance, is_negative")
    .eq("player_id", playerId)
    .single();

  return data as { balance: number; is_negative: boolean } | null;
}

async function statusOf(gameId: string) {
  const { data } = await inspector.from("games").select("status").eq("id", gameId).single();

  return (data as { status: string } | null)?.status ?? null;
}

beforeAll(() => {
  if (!URL_BASE || !ANON_KEY || !SERVICE_KEY || !SECRET) {
    throw new Error(
      "The integration environment is not set. Run this suite through scripts/integration-test.sh.",
    );
  }
});

describe("a game that is created is a row the database holds", () => {
  it("writes the game with the session's banker and the board's symbol", async () => {
    signInAs("user_a");

    const response = await createGame(json({ name: "Integration night", boardSet: "us" }));
    const payload = (await response.json()) as { data: { id: string } };

    expect(response.status).toBe(201);

    // Read back through the inspector: the row exists, the banker is the
    // session's, and the trigger derived the symbol — none of which the response
    // would prove.
    const { data: game } = await inspector
      .from("games")
      .select("host_id, name, board_set, currency_symbol, status")
      .eq("id", payload.data.id)
      .single();

    expect(game).toMatchObject({
      host_id: "user_a",
      name: "Integration night",
      board_set: "us",
      currency_symbol: "$",
      status: "setup",
    });
  });
});

describe("starting a game — the failure this layer exists for", () => {
  it("leaves the game active with one unowned holding per ownable space", async () => {
    signInAs("user_a");

    const response = await patchGame(json({ status: "active" }), context(GAME_EMPTY));

    expect(response.status).toBe(200);

    // **The assertion the mocked tests could not make.** The route used to seed
    // the holdings while the game was still in `setup`, and the holdings policy
    // requires `active`: the insert was refused, the route answered 500, and no
    // holding was written. Here the rows are read back.
    expect(await statusOf(GAME_EMPTY)).toBe("active");

    const holdings = await holdingsOf(GAME_EMPTY);

    expect(holdings).toHaveLength(28);
    for (const holding of holdings) {
      expect(holding).toMatchObject({ owner_player_id: null, houses: 0, mortgaged: false });
    }
  });

  it("refuses a second start, and changes nothing", async () => {
    signInAs("user_a");

    const before = await holdingsOf(GAME_EMPTY);
    const response = await patchGame(json({ status: "active" }), context(GAME_EMPTY));

    expect(response.status).toBe(409);
    expect(await holdingsOf(GAME_EMPTY)).toHaveLength(before.length);
  });
});

describe("a player who is added is a row, and the ninth is refused by the trigger", () => {
  it("writes the player with the game's starting balance", async () => {
    signInAs("user_b");

    const response = await addPlayer(
      json({ name: "Integration Ivy", token: "wheelbarrow", colour: "#45C4C4" }),
      context(GAME_B),
    );

    expect(response.status).toBe(201);

    const { data: player } = await inspector
      .from("players")
      .select("name, token, colour, sort_order, starting_balance, status")
      .eq("game_id", GAME_B)
      .eq("name", "Integration Ivy")
      .single();

    // The starting balance is the trigger's, copied from the game (§7).
    expect(player).toMatchObject({
      name: "Integration Ivy",
      token: "wheelbarrow",
      colour: "#45C4C4",
      starting_balance: 150000,
      status: "active",
    });
  });

  it("refuses a name already at the table, and writes nothing", async () => {
    signInAs("user_b");

    const before = await inspector.from("players").select("id").eq("game_id", GAME_B);

    const response = await addPlayer(
      json({ name: "Carol", token: "dog", colour: "#45C4C4" }),
      context(GAME_B),
    );

    expect(response.status).toBe(409);

    const after = await inspector.from("players").select("id").eq("game_id", GAME_B);
    expect(after.data).toHaveLength((before.data ?? []).length);
  });

  it("refuses a ninth player with §6.3's words, from the database's own trigger", async () => {
    signInAs("user_a");

    const response = await addPlayer(
      json({ name: "Ninth", token: "ninth", colour: "#45C4C4" }),
      context(GAME_FULL),
    );

    expect(response.status).toBe(422);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "rule_refused", message: "the board has eight tokens" },
    });

    // Still eight, straight from the table.
    const { data: players } = await inspector.from("players").select("id").eq("game_id", GAME_FULL);
    expect(players).toHaveLength(8);
  });
});

describe("money written through a route is money in the ledger", () => {
  it("writes one row for a payment and moves the balance", async () => {
    signInAs("user_a");

    const before = await balanceOf(ALICE);
    const response = await writeMovement(
      json({
        kind: "pay_bank",
        fromPlayerId: ALICE,
        amount: 2500,
        memo: "integration",
        idempotencyKey: `integration-pay-${Date.now()}`,
      }),
      context(GAME_LIVE),
    );

    expect(response.status).toBe(201);

    const rows = (await ledgerOf(GAME_LIVE)).filter((row) => row.memo === "integration");
    expect(rows).toHaveLength(1);
    // The bank is the absent end for `pay_bank` (§7): one row, not two.
    expect(rows[0]).toMatchObject({
      kind: "pay_bank",
      from_player_id: ALICE,
      to_player_id: null,
      amount: 2500,
    });

    const after = await balanceOf(ALICE);
    expect(after?.balance).toBe((before?.balance ?? 0) - 2500);
  });

  it("refuses an amount that is not money, and writes no row", async () => {
    signInAs("user_a");

    const before = await ledgerOf(GAME_LIVE);
    const response = await writeMovement(
      json({
        kind: "pay_bank",
        fromPlayerId: ALICE,
        amount: 0,
        idempotencyKey: `integration-zero-${Date.now()}`,
      }),
      context(GAME_LIVE),
    );

    expect(response.status).toBe(400);
    expect(await ledgerOf(GAME_LIVE)).toHaveLength(before.length);
  });

  it("answers a repeat with the first write and writes nothing again", async () => {
    signInAs("user_a");

    const key = `integration-repeat-${Date.now()}`;
    const request = () =>
      writeMovement(
        json({ kind: "pay_bank", fromPlayerId: BOB, amount: 100, idempotencyKey: key }),
        context(GAME_LIVE),
      );

    const first = await request();
    const before = await ledgerOf(GAME_LIVE);

    const second = await request();

    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    // One row for the key, however many times it is sent (§9 rule 7).
    expect(await ledgerOf(GAME_LIVE)).toHaveLength(before.length);
  });

  it("refuses a game that is not the caller's, and writes no row", async () => {
    signInAs("user_b");

    const before = await ledgerOf(GAME_LIVE);
    const response = await writeMovement(
      json({
        kind: "pay_bank",
        fromPlayerId: ALICE,
        amount: 100,
        idempotencyKey: `integration-foreign-${Date.now()}`,
      }),
      context(GAME_LIVE),
    );

    expect(response.status).toBe(404);
    expect(await ledgerOf(GAME_LIVE)).toHaveLength(before.length);
  });

  it("refuses money in a game that has not started", async () => {
    signInAs("user_b");

    const response = await writeMovement(
      json({
        kind: "pay_bank",
        fromPlayerId: "bbbbbbbb-0000-0000-0000-000000000001",
        amount: 100,
        idempotencyKey: `integration-setup-${Date.now()}`,
      }),
      context(GAME_B),
    );

    expect(response.status).toBe(409);
    expect(await ledgerOf(GAME_B)).toHaveLength(0);
  });
});

describe("a collect is one batch in the database", () => {
  it("writes one row per payer, one batch, and credits the collector the sum", async () => {
    signInAs("user_a");

    const before = await balanceOf(ALICE);
    const payers = [
      { playerId: PLAYER(5), amount: 300 },
      { playerId: PLAYER(6), amount: 700 },
      { playerId: PLAYER(7), amount: 1000 },
    ];
    const key = `integration-collect-${Date.now()}`;

    const response = await collect(
      json({ collectorPlayerId: ALICE, payers, idempotencyKey: key }),
      context(GAME_LIVE),
    );

    expect(response.status).toBe(200);

    // Read the batch out of the table rather than out of the answer.
    const { data: rows } = await inspector
      .from("transactions")
      .select("*")
      .eq("game_id", GAME_LIVE)
      .like("idempotency_key", `${key}:%`);

    expect(rows).toHaveLength(3);
    expect(new Set((rows ?? []).map((row) => row.batch_id)).size).toBe(1);
    for (const row of rows ?? []) {
      expect(row).toMatchObject({ kind: "collect", to_player_id: ALICE });
      expect(row.from_player_id).not.toBeNull();
    }

    const after = await balanceOf(ALICE);
    expect(after?.balance).toBe((before?.balance ?? 0) + 2000);
  });

  it("refuses the whole batch for one bad amount, and writes nothing", async () => {
    signInAs("user_a");

    const before = await ledgerOf(GAME_LIVE);
    const key = `integration-collect-bad-${Date.now()}`;

    const response = await collect(
      json({
        collectorPlayerId: ALICE,
        payers: [
          { playerId: PLAYER(5), amount: 300 },
          { playerId: PLAYER(6), amount: 12.5 },
        ],
        idempotencyKey: key,
      }),
      context(GAME_LIVE),
    );

    expect(response.status).toBe(400);

    const { data: rows } = await inspector
      .from("transactions")
      .select("id")
      .like("idempotency_key", `${key}:%`);

    // Not the good row either: the batch is all of it or none of it.
    expect(rows ?? []).toHaveLength(0);
    expect(await ledgerOf(GAME_LIVE)).toHaveLength(before.length);
  });

  it("writes nothing on a repeat", async () => {
    signInAs("user_a");

    const key = `integration-collect-repeat-${Date.now()}`;
    const payers = [{ playerId: PLAYER(8), amount: 500 }];
    const request = () =>
      collect(json({ collectorPlayerId: ALICE, payers, idempotencyKey: key }), context(GAME_LIVE));

    await request();
    const before = await ledgerOf(GAME_LIVE);
    await request();

    expect(await ledgerOf(GAME_LIVE)).toHaveLength(before.length);
  });
});

describe("signed out", () => {
  it("refuses every writing route before it touches the database", async () => {
    signOut();

    const before = await ledgerOf(GAME_LIVE);

    const responses = await Promise.all([
      createGame(json({ name: "Nope", boardSet: "us" })),
      patchGame(json({ name: "Nope" }), context(GAME_LIVE)),
      addPlayer(json({ name: "Nope", token: "dog", colour: "#45C4C4" }), context(GAME_LIVE)),
      writeMovement(
        json({ kind: "pay_bank", fromPlayerId: ALICE, amount: 100, idempotencyKey: "nope" }),
        context(GAME_LIVE),
      ),
      collect(
        json({ collectorPlayerId: ALICE, payers: [{ playerId: BOB, amount: 100 }], idempotencyKey: "nope" }),
        context(GAME_LIVE),
      ),
    ]);

    for (const response of responses) {
      expect(response.status).toBe(401);
    }

    expect(await ledgerOf(GAME_LIVE)).toHaveLength(before.length);
  });
});
