import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";

import {
  GAME_MESSAGES,
  SORT_ORDER_MAX,
  apiError,
  isRecord,
  isUuid,
  isValidColour,
  isValidToken,
  logRoute,
  normalisePlayerName,
  unexpectedFailure,
} from "@/lib/games";
import { createClient } from "@/lib/supabase/server";
import type { ApiResponse, GameRow, PlayerCard, PlayerRow } from "@/lib/types";

/**
 * §8 `POST /api/games/[id]/players` — the banker adds somebody to the table.
 *
 * The session is checked first (§9 rule 17), the game is loaded only if it is the
 * caller's (§9 rule 1), and a game that is not theirs answers 404 exactly as one
 * that does not exist: with the caller's own token the two are indistinguishable,
 * and telling them apart would need a check whose only job is to reveal that a
 * row exists. **This route does not count players.** §6.3's eight-token rule is a
 * trigger in the database, and its refusal is surfaced with its own words rather
 * than re-implemented here — two implementations of one rule is one too many.
 */

type RouteContext = { params: Promise<{ id: string }> };

/** What the game needs to be for this route: the caller's, and in `setup`. */
type HostedGame = Pick<GameRow, "id" | "status" | "starting_balance">;

export async function POST(request: Request, context: RouteContext) {
  const startedAt = Date.now();
  const { id } = await context.params;
  const { userId } = await auth();

  if (!userId) {
    logRoute("POST /api/games/[id]/players", 401, startedAt);
    return NextResponse.json(apiError("no_session", GAME_MESSAGES.noSession), {
      status: 401,
    });
  }

  if (!isUuid(id)) {
    logRoute("POST /api/games/[id]/players", 404, startedAt, "malformed game id");
    return NextResponse.json(apiError("not_found", GAME_MESSAGES.gameNotFound), {
      status: 404,
    });
  }

  let body: unknown;

  try {
    body = await request.json();
  } catch {
    logRoute("POST /api/games/[id]/players", 400, startedAt, "unparseable");
    return NextResponse.json(apiError("validation", GAME_MESSAGES.badRequest), {
      status: 400,
    });
  }

  if (!isRecord(body)) {
    logRoute("POST /api/games/[id]/players", 400, startedAt, "not an object");
    return NextResponse.json(apiError("validation", GAME_MESSAGES.badRequest), {
      status: 400,
    });
  }

  const name = normalisePlayerName(body.name);

  if (name === null) {
    logRoute("POST /api/games/[id]/players", 400, startedAt, "name");
    return NextResponse.json(apiError("validation", GAME_MESSAGES.playerNameInvalid), {
      status: 400,
    });
  }

  // The shape of a token and of a colour, not the list of either: §7 names eight
  // tokens and a palette and the contract defines neither (see the PR).
  if (!isValidToken(body.token)) {
    logRoute("POST /api/games/[id]/players", 400, startedAt, "token");
    return NextResponse.json(apiError("validation", GAME_MESSAGES.tokenInvalid), {
      status: 400,
    });
  }

  if (!isValidColour(body.colour)) {
    logRoute("POST /api/games/[id]/players", 400, startedAt, "colour");
    return NextResponse.json(apiError("validation", GAME_MESSAGES.colourInvalid), {
      status: 400,
    });
  }

  const supabase = await createClient();

  const { data: games, error: gameError } = await supabase
    .from("games")
    .select("id, status, starting_balance")
    .eq("id", id)
    .eq("host_id", userId)
    .limit(1)
    .overrideTypes<HostedGame[], { merge: false }>();

  if (gameError) {
    logRoute("POST /api/games/[id]/players", 500, startedAt, `pg=${gameError.code}`);
    return NextResponse.json(unexpectedFailure(), { status: 500 });
  }

  const game = games?.[0] ?? null;

  if (!game) {
    logRoute("POST /api/games/[id]/players", 404, startedAt, `game=${id}`);
    return NextResponse.json(apiError("not_found", GAME_MESSAGES.gameNotFound), {
      status: 404,
    });
  }

  // §6.2: starting the game locks the player list, and §8 puts this route in
  // `setup` only.
  if (game.status !== "setup") {
    logRoute("POST /api/games/[id]/players", 409, startedAt, `game=${id} ${game.status}`);
    return NextResponse.json(apiError("conflict", GAME_MESSAGES.gameNotSetup), {
      status: 409,
    });
  }

  // Where the card sits. This is not the eight-player rule — the trigger is — it
  // only picks the lowest free seat (0–7, §7) so the table is laid out in the
  // order players were added.
  const { data: seated, error: seatError } = await supabase
    .from("players")
    .select("sort_order")
    .eq("game_id", id)
    .overrideTypes<{ sort_order: number }[], { merge: false }>();

  if (seatError) {
    logRoute("POST /api/games/[id]/players", 500, startedAt, `pg=${seatError.code}`);
    return NextResponse.json(unexpectedFailure(), { status: 500 });
  }

  const taken = new Set((seated ?? []).map((player) => player.sort_order));
  let sortOrder = 0;

  while (taken.has(sortOrder) && sortOrder < SORT_ORDER_MAX) {
    sortOrder += 1;
  }

  // `starting_balance` is not sent: the trigger copies the game's onto the player
  // (§7), so the route cannot get it wrong.
  const { data: inserted, error: insertError } = await supabase
    .from("players")
    .insert({
      game_id: id,
      name,
      token: body.token,
      colour: body.colour,
      sort_order: sortOrder,
    })
    .select("*")
    .overrideTypes<PlayerRow[], { merge: false }>();

  if (insertError) {
    return refuseInsert(insertError, startedAt, id);
  }

  const player = inserted?.[0] ?? null;

  if (!player) {
    logRoute("POST /api/games/[id]/players", 500, startedAt, "no row");
    return NextResponse.json(unexpectedFailure(), { status: 500 });
  }

  logRoute("POST /api/games/[id]/players", 201, startedAt, `game=${id} player=${player.id}`);

  // §8: "The new player, `balance` 0 rows written" — the ledger is untouched. The
  // view would report the player's starting balance and nothing else, because a
  // player created a moment ago cannot have a ledger row, so it is stated here
  // rather than fetched: one fewer query and no way to half-succeed.
  const card: PlayerCard = {
    ...player,
    balance: player.starting_balance,
    is_negative: false,
  };

  return NextResponse.json({ data: card } satisfies ApiResponse<PlayerCard>, {
    status: 201,
  });
}

/**
 * The database's own refusals, turned into §8's codes. Two of these are rules the
 * database owns: the eight-token trigger, and the uniqueness of a name and a
 * token inside a game. Their words are used as they come, because §6.3's sentence
 * for a full table — "the board has eight tokens" — is the one the person at the
 * table should read.
 */
function refuseInsert(
  error: { code?: string; message?: string },
  startedAt: number,
  gameId: string,
): NextResponse {
  const detail = `pg=${error.code ?? "unknown"}`;

  if (error.code === "P0001") {
    logRoute("POST /api/games/[id]/players", 422, startedAt, `game=${gameId} ${detail}`);
    return NextResponse.json(
      apiError("rule_refused", error.message ?? GAME_MESSAGES.tableFull),
      { status: 422 },
    );
  }

  if (error.code === "23505") {
    const taken = error.message?.includes("token")
      ? GAME_MESSAGES.tokenTaken
      : GAME_MESSAGES.playerNameTaken;

    logRoute("POST /api/games/[id]/players", 409, startedAt, `game=${gameId} ${detail}`);
    return NextResponse.json(apiError("conflict", taken), { status: 409 });
  }

  if (error.code === "23514") {
    logRoute("POST /api/games/[id]/players", 400, startedAt, `game=${gameId} ${detail}`);
    return NextResponse.json(apiError("validation", GAME_MESSAGES.colourInvalid), {
      status: 400,
    });
  }

  logRoute("POST /api/games/[id]/players", 500, startedAt, `game=${gameId} ${detail}`);
  return NextResponse.json(unexpectedFailure(), { status: 500 });
}
