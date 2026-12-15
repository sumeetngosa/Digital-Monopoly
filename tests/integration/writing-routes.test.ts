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
import { POST as buyHolding } from "@/app/api/games/[id]/holdings/[holdingId]/route";
import { POST as changeHolding } from "@/app/api/holdings/[id]/route";
import { POST as chargeRent } from "@/app/api/games/[id]/rent/route";
import { POST as declareBankruptcy } from "@/app/api/games/[id]/bankruptcy/route";
import { POST as reverseTransaction } from "@/app/api/transactions/[id]/reverse/route";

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

// GAME_FULL's eight players are the other prefix in the fixtures. The holding
// actions use them so buying and building do not disturb GAME_LIVE's ledger.
const FULL_PLAYER = (seat: number) =>
  `aaaaaaaa-0000-0000-0000-${String(seat).padStart(12, "0")}`;
const FULL_ALICE = FULL_PLAYER(1);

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

/** The buy route's context: the game and the holding are both in the path. */
function holdingContext(id: string, holdingId: string) {
  return { params: Promise.resolve({ id, holdingId }) };
}

/** The holding-action route's context: only the holding is in the path. */
function actionContext(id: string) {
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

/** One holding by the space it is for: the buy test's target. */
async function holdingOf(gameId: string, spaceId: string) {
  const { data } = await inspector
    .from("holdings")
    .select("id, game_id, space_id, owner_player_id, houses, mortgaged, version")
    .eq("game_id", gameId)
    .eq("space_id", spaceId)
    .single();

  return data as {
    id: string;
    game_id: string;
    space_id: string;
    owner_player_id: string | null;
    houses: number;
    mortgaged: boolean;
    version: number;
  } | null;
}

/**
 * Direct setup for a state the real build calls would take six more round trips
 * to reach. This is a fixture write, like the SQL above; the action under test
 * still goes through the route and the function, and the trigger still bumps the
 * version this returns.
 */
async function setHouses(gameId: string, spaceId: string, houses: number) {
  const holding = await holdingOf(gameId, spaceId);
  if (!holding) throw new Error(`no holding for ${spaceId}`);

  const { error } = await inspector
    .from("holdings")
    .update({ houses })
    .eq("id", holding.id);

  if (error) throw new Error(error.message);

  const after = await holdingOf(gameId, spaceId);
  if (!after) throw new Error(`holding ${holding.id} vanished`);

  return after;
}

/**
 * The same fixture write for ownership, houses and the mortgage flag. The rent
 * route and `charge_rent` see only what the tables hold, so the test puts the
 * board into the state it needs and then charges through the real path.
 */
async function setOwner(
  gameId: string,
  spaceId: string,
  ownerPlayerId: string | null,
  options: { houses?: number; mortgaged?: boolean } = {},
) {
  const holding = await holdingOf(gameId, spaceId);
  if (!holding) throw new Error(`no holding for ${spaceId}`);

  const { error } = await inspector
    .from("holdings")
    .update({
      owner_player_id: ownerPlayerId,
      houses: options.houses ?? 0,
      mortgaged: options.mortgaged ?? false,
    })
    .eq("id", holding.id);

  if (error) throw new Error(error.message);

  const after = await holdingOf(gameId, spaceId);
  if (!after) throw new Error(`holding ${holding.id} vanished`);

  return after;
}

type ActionPayload = {
  holding: { id: string; houses: number; mortgaged: boolean; version: number };
  transaction: {
    kind: string;
    amount: number;
    from_player_id: string | null;
    to_player_id: string | null;
  };
};

/** POST one §8 holding action, and return its status and body. */
async function act(holdingId: string, action: string, version: number) {
  const response = await changeHolding(
    json({ action, version }),
    actionContext(holdingId),
  );
  const payload = (await response.json()) as {
    data?: ActionPayload;
    error?: { code: string; message: string };
  };

  return { status: response.status, payload };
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

describe("buying a space debits the printed price and assigns it", () => {
  // GAME_B starts empty of property; starting it through the route is the real
  // §2 step 5, so the holdings the buy needs are the ones the app creates.
  beforeAll(async () => {
    signInAs("user_b");

    if ((await statusOf(GAME_B)) === "setup") {
      const started = await patchGame(json({ status: "active" }), context(GAME_B));
      expect(started.status).toBe(200);
    }
  });

  it("debits the seeded price, assigns the space and bumps its version", async () => {
    signInAs("user_b");

    // Old Kent Road, £60 on the UK board (§6.7).
    const holding = await holdingOf(GAME_B, "uk:01");
    expect(holding).not.toBeNull();
    if (!holding) throw new Error("the started game has no uk:01 holding");

    const before = await balanceOf(CAROL);

    const response = await buyHolding(
      json({ action: "buy", playerId: CAROL }),
      holdingContext(GAME_B, holding.id),
    );
    const payload = (await response.json()) as {
      data: {
        holding: { owner_player_id: string; version: number };
        transaction: {
          kind: string;
          amount: number;
          from_player_id: string;
          to_player_id: string | null;
          holding_id: string;
        };
      };
    };

    expect(response.status).toBe(201);
    expect(payload.data.holding).toMatchObject({
      owner_player_id: CAROL,
      version: 2,
    });
    // The buyer paid the bank the board's price: the direction is in the ends
    // (§7), and the amount is the seeded 6,000 minor units, not anything typed.
    expect(payload.data.transaction).toMatchObject({
      kind: "buy_property",
      amount: 6000,
      from_player_id: CAROL,
      to_player_id: null,
      holding_id: holding.id,
    });

    // Read back from the tables rather than trusting the answer.
    expect(await holdingOf(GAME_B, "uk:01")).toMatchObject({
      owner_player_id: CAROL,
      version: 2,
    });
    expect((await balanceOf(CAROL))?.balance).toBe((before?.balance ?? 0) - 6000);

    const rows = (await ledgerOf(GAME_B)).filter((row) => row.holding_id === holding.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: "buy_property",
      amount: 6000,
      from_player_id: CAROL,
      to_player_id: null,
    });
  });

  it("refuses a second buy with 409, and writes nothing again", async () => {
    signInAs("user_b");

    const holding = await holdingOf(GAME_B, "uk:01");
    if (!holding) throw new Error("the bought holding is missing");

    const before = await ledgerOf(GAME_B);
    const balanceBefore = await balanceOf(CAROL);

    const response = await buyHolding(
      json({ action: "buy", playerId: CAROL }),
      holdingContext(GAME_B, holding.id),
    );

    expect(response.status).toBe(409);
    expect(await ledgerOf(GAME_B)).toHaveLength(before.length);
    expect((await balanceOf(CAROL))?.balance).toBe(balanceBefore?.balance);
  });

  it("refuses a caller who is not the host, and a game that has ended", async () => {
    const target = await holdingOf(GAME_B, "uk:03");
    if (!target) throw new Error("the started game has no uk:03 holding");

    signInAs("user_a");
    const foreign = await buyHolding(
      json({ action: "buy", playerId: CAROL }),
      holdingContext(GAME_B, target.id),
    );
    expect(foreign.status).toBe(404);

    signInAs("user_b");
    const ended = await patchGame(
      json({ status: "ended", winnerPlayerId: CAROL }),
      context(GAME_B),
    );
    expect(ended.status).toBe(200);

    const afterEnd = await buyHolding(
      json({ action: "buy", playerId: CAROL }),
      holdingContext(GAME_B, target.id),
    );
    expect(afterEnd.status).toBe(409);

    // Neither refusal moved the space or the ledger.
    expect((await holdingOf(GAME_B, "uk:03"))?.owner_player_id).toBeNull();
  });
});

describe("the six holding actions move the board's own numbers", () => {
  // GAME_FULL is used so this describe does not disturb GAME_LIVE's ledger: start
  // it through the real route, then own the Brown pair and a railroad for one
  // player so there is property to act on.
  beforeAll(async () => {
    signInAs("user_a");

    if ((await statusOf(GAME_FULL)) === "setup") {
      const started = await patchGame(json({ status: "active" }), context(GAME_FULL));
      expect(started.status).toBe(200);
    }

    for (const spaceId of ["us:01", "us:03", "us:05"]) {
      const holding = await holdingOf(GAME_FULL, spaceId);
      if (!holding) throw new Error(`the started game has no ${spaceId} holding`);

      if (holding.owner_player_id === null) {
        const bought = await buyHolding(
          json({ action: "buy", playerId: FULL_ALICE }),
          holdingContext(GAME_FULL, holding.id),
        );
        expect(bought.status).toBe(201);
      }
    }
  });

  it("builds a house for the printed cost, and refuses an uneven second one", async () => {
    signInAs("user_a");

    const first = await holdingOf(GAME_FULL, "us:01");
    if (!first) throw new Error("the game has no us:01 holding");

    const before = (await balanceOf(FULL_ALICE))?.balance ?? 0;

    const built = await act(first.id, "build_house", first.version);
    expect(built.status).toBe(201);
    expect(built.payload.data?.holding).toMatchObject({
      houses: 1,
      version: first.version + 1,
    });
    expect(built.payload.data?.transaction).toMatchObject({
      kind: "build_house",
      amount: 5000,
      from_player_id: FULL_ALICE,
      to_player_id: null,
    });
    expect((await balanceOf(FULL_ALICE))?.balance).toBe(before - 5000);
    expect(await holdingOf(GAME_FULL, "us:01")).toMatchObject({ houses: 1 });

    // Even building: us:03 has none, so us:01 cannot take its second yet.
    const uneven = await act(first.id, "build_house", first.version + 1);
    expect(uneven.status).toBe(422);
    expect(uneven.payload.error?.code).toBe("rule_refused");

    const second = await holdingOf(GAME_FULL, "us:03");
    if (!second) throw new Error("the game has no us:03 holding");

    const builtSecond = await act(second.id, "build_house", second.version);
    expect(builtSecond.status).toBe(201);
    expect(builtSecond.payload.data?.holding).toMatchObject({ houses: 1 });
    expect((await balanceOf(FULL_ALICE))?.balance).toBe(before - 10000);
  });

  it("builds a hotel over four houses, then sells the hotel and a house", async () => {
    signInAs("user_a");

    const first = await setHouses(GAME_FULL, "us:01", 4);
    await setHouses(GAME_FULL, "us:03", 4);

    const before = (await balanceOf(FULL_ALICE))?.balance ?? 0;

    const hotel = await act(first.id, "build_hotel", first.version);
    expect(hotel.status).toBe(201);
    expect(hotel.payload.data?.holding).toMatchObject({
      houses: 5,
      version: first.version + 1,
    });
    expect(hotel.payload.data?.transaction).toMatchObject({
      kind: "build_hotel",
      amount: 5000,
      from_player_id: FULL_ALICE,
      to_player_id: null,
    });
    expect((await balanceOf(FULL_ALICE))?.balance).toBe(before - 5000);

    const withHotel = await holdingOf(GAME_FULL, "us:01");
    if (!withHotel) throw new Error("the hotel holding vanished");

    const soldHotel = await act(withHotel.id, "sell_hotel", withHotel.version);
    expect(soldHotel.status).toBe(201);
    expect(soldHotel.payload.data?.holding).toMatchObject({
      houses: 4,
      version: withHotel.version + 1,
    });
    expect(soldHotel.payload.data?.transaction).toMatchObject({
      kind: "sell_hotel",
      amount: 2500,
      from_player_id: null,
      to_player_id: FULL_ALICE,
    });
    expect((await balanceOf(FULL_ALICE))?.balance).toBe(before - 2500);

    const backToFour = await holdingOf(GAME_FULL, "us:01");
    if (!backToFour) throw new Error("the sold hotel holding vanished");

    const soldHouse = await act(backToFour.id, "sell_house", backToFour.version);
    expect(soldHouse.status).toBe(201);
    expect(soldHouse.payload.data?.holding).toMatchObject({ houses: 3 });
    expect(soldHouse.payload.data?.transaction).toMatchObject({
      kind: "sell_house",
      amount: 2500,
      from_player_id: null,
      to_player_id: FULL_ALICE,
    });
    expect((await balanceOf(FULL_ALICE))?.balance).toBe(before);

    // us:01 now has three and us:03 four: selling from us:01 is not even.
    const afterSell = await holdingOf(GAME_FULL, "us:01");
    if (!afterSell) throw new Error("the sold holding vanished");

    const uneven = await act(afterSell.id, "sell_house", afterSell.version);
    expect(uneven.status).toBe(422);
  });

  it("mortgages for the mortgage value, refuses a stale version, and redeems for value plus 10%", async () => {
    signInAs("user_a");

    const railroad = await holdingOf(GAME_FULL, "us:05");
    if (!railroad) throw new Error("the game has no us:05 holding");
    expect(railroad).toMatchObject({
      owner_player_id: FULL_ALICE,
      houses: 0,
      mortgaged: false,
    });

    const before = (await balanceOf(FULL_ALICE))?.balance ?? 0;

    const mortgage = await act(railroad.id, "mortgage", railroad.version);
    expect(mortgage.status).toBe(201);
    expect(mortgage.payload.data?.holding).toMatchObject({
      mortgaged: true,
      version: railroad.version + 1,
    });
    expect(mortgage.payload.data?.transaction).toMatchObject({
      kind: "mortgage",
      amount: 10000,
      from_player_id: null,
      to_player_id: FULL_ALICE,
    });
    expect((await balanceOf(FULL_ALICE))?.balance).toBe(before + 10000);
    expect(await holdingOf(GAME_FULL, "us:05")).toMatchObject({ mortgaged: true });

    // The version read before the mortgage is stale now: 409, never a re-apply.
    const stale = await act(railroad.id, "redeem", railroad.version);
    expect(stale.status).toBe(409);
    expect(stale.payload.error?.code).toBe("conflict");

    const mortgaged = await holdingOf(GAME_FULL, "us:05");
    if (!mortgaged) throw new Error("the mortgaged holding vanished");

    const redeem = await act(mortgaged.id, "redeem", mortgaged.version);
    expect(redeem.status).toBe(201);
    expect(redeem.payload.data?.holding).toMatchObject({
      mortgaged: false,
      version: mortgaged.version + 1,
    });
    expect(redeem.payload.data?.transaction).toMatchObject({
      kind: "redeem",
      amount: 11000,
      from_player_id: FULL_ALICE,
      to_player_id: null,
    });
    expect((await balanceOf(FULL_ALICE))?.balance).toBe(before + 10000 - 11000);
    expect(await holdingOf(GAME_FULL, "us:05")).toMatchObject({ mortgaged: false });
  });

  it("answers 404 to a banker who does not host the game", async () => {
    const holding = await holdingOf(GAME_FULL, "us:01");
    if (!holding) throw new Error("the game has no us:01 holding");

    signInAs("user_b");

    const response = await act(holding.id, "build_house", holding.version);

    expect(response.status).toBe(404);
    expect(response.payload.error?.code).toBe("not_found");
  });
});

describe("charging rent moves the board's own amount", () => {
  // A fresh game, started through the real routes: the holdings `charge_rent`
  // needs are the ones the app creates, and GAME_LIVE's direct insert has none.
  // The board is then put into the state each rule needs with a fixture write;
  // the charge itself always goes through the route and the function.
  let gameId = "";
  let ownerId = "";
  let payerId = "";
  let outId = "";
  let attempt = 0;

  const nextKey = () => `integration-rent-${Date.now()}-${attempt++}`;

  type RentPayload = {
    data?: {
      rent: number;
      working: {
        basis: string;
        ownedInGroup: number;
        doubled: boolean;
        diceTotal: number | null;
      };
      transaction: {
        id: string;
        kind: string;
        amount: number;
        from_player_id: string | null;
        to_player_id: string | null;
        holding_id: string | null;
      };
    };
    error?: { code: string; message: string };
  };

  async function rentAs(body: Record<string, unknown>) {
    const response = await chargeRent(json(body), context(gameId));
    const payload = (await response.json()) as RentPayload;

    return { status: response.status, payload };
  }

  beforeAll(async () => {
    signInAs("user_a");

    const created = await createGame(
      json({ name: `Rent night ${Date.now()}`, boardSet: "us" }),
    );
    expect(created.status).toBe(201);
    gameId = ((await created.json()) as { data: { id: string } }).data.id;

    const ids: string[] = [];

    for (const [name, token] of [
      ["Rent Owner", "dog"],
      ["Rent Payer", "car"],
      ["Rent Out", "hat"],
    ] as const) {
      const added = await addPlayer(
        json({ name, token, colour: "#45C4C4" }),
        context(gameId),
      );
      expect(added.status).toBe(201);
      ids.push(((await added.json()) as { data: { id: string } }).data.id);
    }

    [ownerId, payerId, outId] = ids;

    const started = await patchGame(json({ status: "active" }), context(gameId));
    expect(started.status).toBe(200);
  });

  it("charges a street's printed base rent, one row from payer to owner", async () => {
    signInAs("user_a");

    // Mediterranean Avenue, Brown, $2 base. The owner does not hold the group,
    // so there is no doubling.
    const holding = await setOwner(gameId, "us:01", ownerId);
    const payerBefore = await balanceOf(payerId);
    const ownerBefore = await balanceOf(ownerId);

    const { status, payload } = await rentAs({
      holdingId: holding.id,
      payerPlayerId: payerId,
      idempotencyKey: nextKey(),
    });

    expect(status).toBe(201);
    expect(payload.data?.rent).toBe(200);
    expect(payload.data?.working).toEqual({
      basis: "street",
      ownedInGroup: 1,
      doubled: false,
      diceTotal: null,
    });
    expect(payload.data?.transaction).toMatchObject({
      kind: "rent",
      amount: 200,
      from_player_id: payerId,
      to_player_id: ownerId,
      holding_id: holding.id,
    });

    // Read back from the table, and the balances from the view.
    const rows = (await ledgerOf(gameId)).filter(
      (row) => row.id === payload.data?.transaction.id,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: "rent",
      amount: 200,
      from_player_id: payerId,
      to_player_id: ownerId,
      holding_id: holding.id,
    });

    expect((await balanceOf(payerId))?.balance).toBe((payerBefore?.balance ?? 0) - 200);
    expect((await balanceOf(ownerId))?.balance).toBe((ownerBefore?.balance ?? 0) + 200);
  });

  it("doubles an unimproved street when the owner holds the whole colour group", async () => {
    signInAs("user_a");

    // The Brown pair, both unimproved and unmortgaged: one lot doubles.
    await setOwner(gameId, "us:01", ownerId);
    const holding = await setOwner(gameId, "us:03", ownerId);

    const { status, payload } = await rentAs({
      holdingId: holding.id,
      payerPlayerId: payerId,
      idempotencyKey: nextKey(),
    });

    expect(status).toBe(201);
    // Baltic Avenue's printed base is $4; doubled is $8.
    expect(payload.data?.rent).toBe(800);
    expect(payload.data?.working).toEqual({
      basis: "street",
      ownedInGroup: 2,
      doubled: true,
      diceTotal: null,
    });
    expect(payload.data?.transaction).toMatchObject({ amount: 800 });
  });

  it("charges the printed table with houses, never doubled", async () => {
    signInAs("user_a");

    // Mediterranean with two houses: $30, still in a full group.
    await setOwner(gameId, "us:01", ownerId, { houses: 2 });
    const holding = await setOwner(gameId, "us:03", ownerId, { houses: 2 });

    const { status, payload } = await rentAs({
      holdingId: holding.id,
      payerPlayerId: payerId,
      idempotencyKey: nextKey(),
    });

    expect(status).toBe(201);
    // Baltic Avenue, two houses, is $60 on the printed table.
    expect(payload.data?.rent).toBe(6000);
    expect(payload.data?.working).toEqual({
      basis: "street",
      ownedInGroup: 2,
      doubled: false,
      diceTotal: null,
    });
  });

  it("charges a railroad by how many the owner holds", async () => {
    signInAs("user_a");

    const first = await setOwner(gameId, "us:05", ownerId);

    const one = await rentAs({
      holdingId: first.id,
      payerPlayerId: payerId,
      idempotencyKey: nextKey(),
    });

    expect(one.status).toBe(201);
    expect(one.payload.data?.rent).toBe(2500);
    expect(one.payload.data?.working).toEqual({
      basis: "railroad",
      ownedInGroup: 1,
      doubled: false,
      diceTotal: null,
    });

    const second = await setOwner(gameId, "us:15", ownerId);

    const two = await rentAs({
      holdingId: second.id,
      payerPlayerId: payerId,
      idempotencyKey: nextKey(),
    });

    expect(two.status).toBe(201);
    expect(two.payload.data?.rent).toBe(5000);
    expect(two.payload.data?.working).toEqual({
      basis: "railroad",
      ownedInGroup: 2,
      doubled: false,
      diceTotal: null,
    });
  });

  it("charges a utility by the dice total, ten times for both", async () => {
    signInAs("user_a");

    const first = await setOwner(gameId, "us:12", ownerId);

    const single = await rentAs({
      holdingId: first.id,
      payerPlayerId: payerId,
      diceTotal: 7,
      idempotencyKey: nextKey(),
    });

    expect(single.status).toBe(201);
    expect(single.payload.data?.rent).toBe(2800);
    expect(single.payload.data?.working).toEqual({
      basis: "utility",
      ownedInGroup: 1,
      doubled: false,
      diceTotal: 7,
    });

    const second = await setOwner(gameId, "us:28", ownerId);

    const both = await rentAs({
      holdingId: second.id,
      payerPlayerId: payerId,
      diceTotal: 7,
      idempotencyKey: nextKey(),
    });

    expect(both.status).toBe(201);
    expect(both.payload.data?.rent).toBe(7000);
    expect(both.payload.data?.working).toEqual({
      basis: "utility",
      ownedInGroup: 2,
      doubled: false,
      diceTotal: 7,
    });
  });

  it("refuses a mortgaged space with 422, and writes nothing", async () => {
    signInAs("user_a");

    const holding = await setOwner(gameId, "us:05", ownerId, { mortgaged: true });
    const before = await ledgerOf(gameId);

    const { status, payload } = await rentAs({
      holdingId: holding.id,
      payerPlayerId: payerId,
      idempotencyKey: nextKey(),
    });

    expect(status).toBe(422);
    expect(payload.error?.code).toBe("rule_refused");
    expect(payload.error?.message).toContain("mortgaged");
    expect(await ledgerOf(gameId)).toHaveLength(before.length);
  });

  it("refuses an unowned space and a payer who is out", async () => {
    signInAs("user_a");

    const unowned = await holdingOf(gameId, "us:06");
    if (!unowned) throw new Error("the game has no us:06 holding");

    const nobody = await rentAs({
      holdingId: unowned.id,
      payerPlayerId: payerId,
      idempotencyKey: nextKey(),
    });

    expect(nobody.status).toBe(422);
    expect(nobody.payload.error?.message).toContain("Nobody owns");

    // §6.9: a bankrupt player is out. A fixture write puts one out, and the
    // route and the function still refuse the charge.
    const { error } = await inspector
      .from("players")
      .update({ status: "bankrupt" })
      .eq("id", outId);
    if (error) throw new Error(error.message);

    const owned = await holdingOf(gameId, "us:03");
    if (!owned) throw new Error("the game has no us:03 holding");

    const before = await ledgerOf(gameId);

    const out = await rentAs({
      holdingId: owned.id,
      payerPlayerId: outId,
      idempotencyKey: nextKey(),
    });

    expect(out.status).toBe(422);
    expect(out.payload.error?.message).toContain("out");
    expect(await ledgerOf(gameId)).toHaveLength(before.length);
  });

  it("answers a replayed key with 409 and charges once", async () => {
    signInAs("user_a");

    const holding = await holdingOf(gameId, "us:01");
    if (!holding) throw new Error("the game has no us:01 holding");

    const key = nextKey();
    const request = () =>
      rentAs({ holdingId: holding.id, payerPlayerId: payerId, idempotencyKey: key });

    const first = await request();
    const afterFirst = await ledgerOf(gameId);

    const second = await request();

    expect(first.status).toBe(201);
    expect(second.status).toBe(409);
    expect(second.payload.error?.code).toBe("conflict");
    // One row for the key, however many times it is sent (§7's unique key).
    expect(await ledgerOf(gameId)).toHaveLength(afterFirst.length);
  });

  it("answers 404 to a banker who does not host the game", async () => {
    const holding = await holdingOf(gameId, "us:01");
    if (!holding) throw new Error("the game has no us:01 holding");

    signInAs("user_b");

    const before = await ledgerOf(gameId);
    const { status, payload } = await rentAs({
      holdingId: holding.id,
      payerPlayerId: payerId,
      idempotencyKey: nextKey(),
    });

    expect(status).toBe(404);
    expect(payload.error?.code).toBe("not_found");
    expect(await ledgerOf(gameId)).toHaveLength(before.length);

    signInAs("user_a");
  });
});

describe("bankruptcy is one operation: cash, property and the player, together", () => {
  // A fresh game started through the real routes. Each case uses its own player,
  // so the three creditor outcomes do not depend on each other's state; the
  // holdings and cash they start with are fixture writes, while the bankruptcy
  // itself always goes through the route and `bankrupt_player`.
  let gameId = "";
  let positiveId = "";
  let negativeId = "";
  let creditorId = "";
  let bankId = "";
  let firstKey = "";
  let firstTransactionId = "";
  let attempt = 0;

  const nextKey = () => `integration-bankruptcy-${Date.now()}-${attempt++}`;

  type BankruptcyPayload = {
    data?: {
      transactions: {
        id: string;
        kind: string;
        amount: number;
        from_player_id: string | null;
        to_player_id: string | null;
        batch_id: string | null;
      }[];
      holdings: {
        space_id: string;
        owner_player_id: string | null;
        houses: number;
      }[];
      balances: { player_id: string; balance: number }[];
    };
    error?: { code: string; message: string };
  };

  async function bankruptcyAs(body: Record<string, unknown>) {
    const response = await declareBankruptcy(json(body), context(gameId));
    const payload = (await response.json()) as BankruptcyPayload;

    return { status: response.status, payload };
  }

  async function playerOf(playerId: string) {
    const { data } = await inspector
      .from("players")
      .select("status, bankrupt_to_player_id")
      .eq("id", playerId)
      .single();

    return data as {
      status: string;
      bankrupt_to_player_id: string | null;
    } | null;
  }

  beforeAll(async () => {
    signInAs("user_a");

    const created = await createGame(
      json({ name: `Bankruptcy night ${Date.now()}`, boardSet: "us" }),
    );
    expect(created.status).toBe(201);
    gameId = ((await created.json()) as { data: { id: string } }).data.id;

    const ids: string[] = [];

    for (const [name, token] of [
      ["Bust Positive", "boot"],
      ["Bust Negative", "thimble"],
      ["Creditor", "iron"],
      ["Bust Bank", "tophat"],
    ] as const) {
      const added = await addPlayer(
        json({ name, token, colour: "#45C4C4" }),
        context(gameId),
      );
      expect(added.status).toBe(201);
      ids.push(((await added.json()) as { data: { id: string } }).data.id);
    }

    [positiveId, negativeId, creditorId, bankId] = ids;

    const started = await patchGame(json({ status: "active" }), context(gameId));
    expect(started.status).toBe(200);
  });

  it("moves positive cash and every space, houses and all, to a player creditor", async () => {
    signInAs("user_a");

    await setOwner(gameId, "us:01", positiveId, { houses: 2 });
    await setOwner(gameId, "us:05", positiveId);

    const playerBefore = await balanceOf(positiveId);
    const creditorBefore = await balanceOf(creditorId);
    expect(playerBefore?.balance).toBe(150000);

    firstKey = nextKey();

    const { status, payload } = await bankruptcyAs({
      playerId: positiveId,
      creditorPlayerId: creditorId,
      idempotencyKey: firstKey,
    });

    expect(status).toBe(200);

    const transactions = payload.data?.transactions ?? [];
    expect(transactions).toHaveLength(1);
    expect(transactions[0]).toMatchObject({
      kind: "bankruptcy",
      amount: playerBefore?.balance,
      from_player_id: positiveId,
      to_player_id: creditorId,
    });
    expect(transactions[0].batch_id).not.toBeNull();

    firstTransactionId = transactions[0].id;

    // The property moved with its houses (§6.9), read back from the table.
    const moved = payload.data?.holdings ?? [];
    expect(moved).toHaveLength(2);
    for (const holding of moved) {
      expect(holding).toMatchObject({ owner_player_id: creditorId });
    }

    expect(await holdingOf(gameId, "us:01")).toMatchObject({
      owner_player_id: creditorId,
      houses: 2,
    });
    expect(await holdingOf(gameId, "us:05")).toMatchObject({
      owner_player_id: creditorId,
    });

    // The player is out, the creditor was paid, and the outgoing balance is zero.
    expect(await playerOf(positiveId)).toMatchObject({
      status: "bankrupt",
      bankrupt_to_player_id: creditorId,
    });
    expect((await balanceOf(positiveId))?.balance).toBe(0);
    expect((await balanceOf(creditorId))?.balance).toBe(
      (creditorBefore?.balance ?? 0) + (playerBefore?.balance ?? 0),
    );

    // The row is in the ledger, read straight from the table.
    const rows = (await ledgerOf(gameId)).filter((row) => row.id === firstTransactionId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: "bankruptcy",
      amount: playerBefore?.balance,
      from_player_id: positiveId,
      to_player_id: creditorId,
    });
  });

  it("answers a repeat with the same batch and writes nothing again", async () => {
    signInAs("user_a");

    const before = await ledgerOf(gameId);

    const { status, payload } = await bankruptcyAs({
      playerId: positiveId,
      creditorPlayerId: creditorId,
      idempotencyKey: firstKey,
    });

    expect(status).toBe(200);
    expect(payload.data?.transactions).toHaveLength(1);
    expect(payload.data?.transactions[0].id).toBe(firstTransactionId);
    // Still one row for that batch.
    expect(await ledgerOf(gameId)).toHaveLength(before.length);
  });

  it("absorbs a negative balance: the creditor pays, and the outgoing player ends at zero", async () => {
    signInAs("user_a");

    await setOwner(gameId, "us:06", negativeId, { houses: 1 });

    // §2 step 15 allows a payment to take a player below zero.
    const payment = await writeMovement(
      json({
        kind: "pay_bank",
        fromPlayerId: negativeId,
        amount: 200000,
        idempotencyKey: `integration-negative-${Date.now()}`,
      }),
      context(gameId),
    );
    expect(payment.status).toBe(201);

    const playerBefore = await balanceOf(negativeId);
    const creditorBefore = await balanceOf(creditorId);
    expect(playerBefore?.balance).toBe(-50000);

    const { status, payload } = await bankruptcyAs({
      playerId: negativeId,
      creditorPlayerId: creditorId,
      idempotencyKey: nextKey(),
    });

    expect(status).toBe(200);

    const transactions = payload.data?.transactions ?? [];
    expect(transactions).toHaveLength(1);
    // The debt is written: the creditor pays the shortfall, not the other way.
    expect(transactions[0]).toMatchObject({
      kind: "bankruptcy",
      amount: 50000,
      from_player_id: creditorId,
      to_player_id: negativeId,
    });

    expect(await holdingOf(gameId, "us:06")).toMatchObject({
      owner_player_id: creditorId,
      houses: 1,
    });
    expect((await balanceOf(negativeId))?.balance).toBe(0);
    expect((await balanceOf(creditorId))?.balance).toBe(
      (creditorBefore?.balance ?? 0) - 50000,
    );
    expect(await playerOf(negativeId)).toMatchObject({
      status: "bankrupt",
      bankrupt_to_player_id: creditorId,
    });
  });

  it("leaves the spaces unowned and the houses gone when the bank is the creditor", async () => {
    signInAs("user_a");

    await setOwner(gameId, "us:08", bankId, { houses: 3 });

    const playerBefore = await balanceOf(bankId);
    expect(playerBefore?.balance).toBe(150000);

    const { status, payload } = await bankruptcyAs({
      playerId: bankId,
      creditorPlayerId: null,
      idempotencyKey: nextKey(),
    });

    expect(status).toBe(200);

    const transactions = payload.data?.transactions ?? [];
    expect(transactions).toHaveLength(1);
    // The bank is the absent end (§7).
    expect(transactions[0]).toMatchObject({
      kind: "bankruptcy",
      amount: playerBefore?.balance,
      from_player_id: bankId,
      to_player_id: null,
    });

    expect(await holdingOf(gameId, "us:08")).toMatchObject({
      owner_player_id: null,
      houses: 0,
    });
    expect((await balanceOf(bankId))?.balance).toBe(0);
    expect(await playerOf(bankId)).toMatchObject({
      status: "bankrupt",
      bankrupt_to_player_id: null,
    });
  });

  it("refuses a later charge to the bankrupt player", async () => {
    signInAs("user_a");

    const holding = await holdingOf(gameId, "us:01");
    if (!holding) throw new Error("the game has no us:01 holding");
    expect(holding.owner_player_id).toBe(creditorId);

    const before = await ledgerOf(gameId);

    // The rent route asks `charge_rent`, which re-checks the payer inside its
    // transaction (§9 rule 13).
    const response = await chargeRent(
      json({
        holdingId: holding.id,
        payerPlayerId: positiveId,
        idempotencyKey: `integration-charge-out-${Date.now()}`,
      }),
      context(gameId),
    );
    const payload = (await response.json()) as {
      data?: unknown;
      error?: { code: string; message: string };
    };

    expect(response.status).toBe(422);
    expect(payload.error?.code).toBe("rule_refused");
    expect(payload.error?.message).toContain("out");
    expect(await ledgerOf(gameId)).toHaveLength(before.length);
  });
});

describe("a reversal is a linked opposite row, once, and a batch reverses whole", () => {
  // A fresh game started through the real routes. Its ledger holds one two-sided
  // payment and one collect, so a single reversal and a batch reversal are both
  // exercised on rows the app itself wrote; the reverse calls go through the
  // route and `reverse_transaction`.
  let gameId = "";
  let payerId = "";
  let payeeId = "";
  let thirdId = "";
  let paymentId = "";
  let reversalId = "";
  let paymentKey = "";
  let collectRowId = "";
  let collectRowIds: string[] = [];
  let collectKey = "";
  let attempt = 0;

  const nextKey = () => `integration-reverse-${Date.now()}-${attempt++}`;

  type ReversePayload = {
    data?: {
      transactions: {
        id: string;
        kind: string;
        amount: number;
        from_player_id: string | null;
        to_player_id: string | null;
        holding_id: string | null;
        batch_id: string | null;
        reverses_transaction_id: string | null;
      }[];
      balances: { player_id: string; balance: number }[];
    };
    error?: { code: string; message: string };
  };

  async function reverseAs(transactionId: string, idempotencyKey: string) {
    const response = await reverseTransaction(
      json({ idempotencyKey }),
      actionContext(transactionId),
    );
    const payload = (await response.json()) as ReversePayload;

    return { status: response.status, payload };
  }

  beforeAll(async () => {
    signInAs("user_a");

    const created = await createGame(
      json({ name: `Reversal night ${Date.now()}`, boardSet: "us" }),
    );
    expect(created.status).toBe(201);
    gameId = ((await created.json()) as { data: { id: string } }).data.id;

    const ids: string[] = [];

    for (const [name, token] of [
      ["Rev Payer", "dog"],
      ["Rev Payee", "car"],
      ["Rev Third", "hat"],
    ] as const) {
      const added = await addPlayer(
        json({ name, token, colour: "#45C4C4" }),
        context(gameId),
      );
      expect(added.status).toBe(201);
      ids.push(((await added.json()) as { data: { id: string } }).data.id);
    }

    [payerId, payeeId, thirdId] = ids;

    const started = await patchGame(json({ status: "active" }), context(gameId));
    expect(started.status).toBe(200);
  });

  it("reverses one payment, both balances return, and the original stays", async () => {
    signInAs("user_a");

    const payerBefore = await balanceOf(payerId);
    const payeeBefore = await balanceOf(payeeId);

    paymentKey = nextKey();

    const movement = await writeMovement(
      json({
        kind: "pay_player",
        fromPlayerId: payerId,
        toPlayerId: payeeId,
        amount: 5000,
        idempotencyKey: paymentKey,
      }),
      context(gameId),
    );
    expect(movement.status).toBe(201);

    const moved = (await movement.json()) as {
      data: { transactions: { id: string }[] };
    };
    paymentId = moved.data.transactions[0].id;

    expect((await balanceOf(payerId))?.balance).toBe((payerBefore?.balance ?? 0) - 5000);
    expect((await balanceOf(payeeId))?.balance).toBe((payeeBefore?.balance ?? 0) + 5000);

    const key = nextKey();
    const { status, payload } = await reverseAs(paymentId, key);

    expect(status).toBe(200);

    const rows = payload.data?.transactions ?? [];
    expect(rows).toHaveLength(1);
    // The exact opposite: the ends swap and the amount stays (§6.6).
    expect(rows[0]).toMatchObject({
      kind: "reversal",
      amount: 5000,
      from_player_id: payeeId,
      to_player_id: payerId,
      reverses_transaction_id: paymentId,
    });
    expect(rows[0].batch_id).not.toBeNull();

    reversalId = rows[0].id;

    // Both balances are back where they were.
    expect((await balanceOf(payerId))?.balance).toBe(payerBefore?.balance);
    expect((await balanceOf(payeeId))?.balance).toBe(payeeBefore?.balance);

    // The original is untouched and still in the table; the reversal links to it.
    const ledger = await ledgerOf(gameId);
    const original = ledger.find((row) => row.id === paymentId);
    expect(original).toMatchObject({
      kind: "pay_player",
      amount: 5000,
      from_player_id: payerId,
      to_player_id: payeeId,
      reverses_transaction_id: null,
    });

    const reversal = ledger.find((row) => row.id === reversalId);
    expect(reversal).toMatchObject({
      kind: "reversal",
      amount: 5000,
      from_player_id: payeeId,
      to_player_id: payerId,
      reverses_transaction_id: paymentId,
    });

    // §6.6: a row is reversed once. Another key for the same row is a 409.
    const before = await ledgerOf(gameId);
    const again = await reverseAs(paymentId, nextKey());

    expect(again.status).toBe(409);
    expect(again.payload.error?.code).toBe("conflict");
    expect(await ledgerOf(gameId)).toHaveLength(before.length);
  });

  it("refuses a reversal of a reversal", async () => {
    signInAs("user_a");

    const before = await ledgerOf(gameId);

    const { status, payload } = await reverseAs(reversalId, nextKey());

    expect(status).toBe(422);
    expect(payload.error?.code).toBe("rule_refused");
    expect(await ledgerOf(gameId)).toHaveLength(before.length);
  });

  it("reverses every row of a collect when one row is reversed", async () => {
    signInAs("user_a");

    const collectorBefore = await balanceOf(payeeId);
    const payerBefore = await balanceOf(payerId);
    const thirdBefore = await balanceOf(thirdId);

    collectKey = nextKey();

    const collected = await collect(
      json({
        collectorPlayerId: payeeId,
        payers: [
          { playerId: payerId, amount: 300 },
          { playerId: thirdId, amount: 700 },
        ],
        idempotencyKey: collectKey,
      }),
      context(gameId),
    );
    expect(collected.status).toBe(200);

    const batch = (await collected.json()) as {
      data: {
        transactions: {
          id: string;
          batch_id: string | null;
          amount: number;
          from_player_id: string | null;
          to_player_id: string | null;
        }[];
      };
    };
    collectRowIds = batch.data.transactions.map((row) => row.id);
    expect(collectRowIds).toHaveLength(2);
    collectRowId = collectRowIds[0];
    const collectBatch = batch.data.transactions[0].batch_id;
    expect(collectBatch).not.toBeNull();

    const originals = new Map(batch.data.transactions.map((row) => [row.id, row]));

    const returnKey = nextKey();
    const { status, payload } = await reverseAs(collectRowId, returnKey);

    expect(status).toBe(200);

    const rows = payload.data?.transactions ?? [];
    // One reversal per row of the batch, all in one new batch (§6.6).
    expect(rows).toHaveLength(2);
    expect(new Set(rows.map((row) => row.batch_id)).size).toBe(1);
    expect(rows.map((row) => row.reverses_transaction_id).sort()).toEqual(
      [...collectRowIds].sort(),
    );

    for (const row of rows) {
      const original = originals.get(row.reverses_transaction_id ?? "");

      expect(original).toBeDefined();
      if (!original) throw new Error("the reversal names a row not in the collect");

      expect(row.kind).toBe("reversal");
      expect(row.amount).toBe(original.amount);
      // The ends swap: the collector pays each payer back.
      expect(row.from_player_id).toBe(original.to_player_id);
      expect(row.to_player_id).toBe(original.from_player_id);
    }

    expect((await balanceOf(payeeId))?.balance).toBe(collectorBefore?.balance);
    expect((await balanceOf(payerId))?.balance).toBe(payerBefore?.balance);
    expect((await balanceOf(thirdId))?.balance).toBe(thirdBefore?.balance);

    // The collect rows themselves are untouched.
    const ledger = await ledgerOf(gameId);
    const collects = ledger.filter((row) => row.batch_id === collectBatch);
    expect(collects).toHaveLength(2);
    for (const row of collects) {
      expect(row.kind).toBe("collect");
      expect(row.reverses_transaction_id).toBeNull();
    }

    // A replay of exactly this reversal writes nothing again.
    const beforeReplay = await ledgerOf(gameId);
    const replay = await reverseAs(collectRowId, returnKey);

    expect(replay.status).toBe(200);
    expect(replay.payload.data?.transactions).toHaveLength(2);
    expect(await ledgerOf(gameId)).toHaveLength(beforeReplay.length);
  });

  it("answers 404 to a banker who does not host the game", async () => {
    signInAs("user_b");

    const before = await ledgerOf(gameId);
    const { status, payload } = await reverseAs(paymentId, nextKey());

    expect(status).toBe(404);
    expect(payload.error?.code).toBe("not_found");
    expect(await ledgerOf(gameId)).toHaveLength(before.length);

    signInAs("user_a");
  });

  it("refuses a reversal on an ended game", async () => {
    signInAs("user_a");

    // A row that has not been reversed, so only the game's state can refuse it.
    const movement = await writeMovement(
      json({
        kind: "pay_bank",
        fromPlayerId: thirdId,
        amount: 100,
        idempotencyKey: nextKey(),
      }),
      context(gameId),
    );
    expect(movement.status).toBe(201);

    const moved = (await movement.json()) as {
      data: { transactions: { id: string }[] };
    };
    const freshRow = moved.data.transactions[0].id;

    const ended = await patchGame(
      json({ status: "ended", winnerPlayerId: payerId }),
      context(gameId),
    );
    expect(ended.status).toBe(200);

    const before = await ledgerOf(gameId);
    const { status, payload } = await reverseAs(freshRow, nextKey());

    expect(status).toBe(409);
    expect(payload.error?.code).toBe("conflict");
    expect(await ledgerOf(gameId)).toHaveLength(before.length);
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
      buyHolding(
        json({ action: "buy", playerId: ALICE }),
        holdingContext(GAME_LIVE, "dddddddd-0000-0000-0000-000000000001"),
      ),
      changeHolding(
        json({ action: "build_house", version: 1 }),
        actionContext("dddddddd-0000-0000-0000-000000000001"),
      ),
      chargeRent(
        json({
          holdingId: "dddddddd-0000-0000-0000-000000000001",
          payerPlayerId: ALICE,
          idempotencyKey: "nope",
        }),
        context(GAME_LIVE),
      ),
      declareBankruptcy(
        json({
          playerId: ALICE,
          creditorPlayerId: null,
          idempotencyKey: "nope",
        }),
        context(GAME_LIVE),
      ),
      reverseTransaction(
        json({ idempotencyKey: "nope" }),
        actionContext("eeeeeeee-0000-0000-0000-000000000001"),
      ),
    ]);

    for (const response of responses) {
      expect(response.status).toBe(401);
    }

    expect(await ledgerOf(GAME_LIVE)).toHaveLength(before.length);
  });
});
