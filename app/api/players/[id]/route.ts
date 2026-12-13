import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";

import {
  GAME_MESSAGES,
  apiError,
  isRecord,
  isUuid,
  isValidColour,
  isValidSortOrder,
  isValidStartingBalance,
  isValidToken,
  logRoute,
  normalisePlayerName,
  unexpectedFailure,
} from "@/lib/games";
import { createClient } from "@/lib/supabase/server";
import type {
  ApiResponse,
  GameRow,
  PlayerBalanceRow,
  PlayerCard,
  PlayerRow,
} from "@/lib/types";

/**
 * §8 `PATCH` and `DELETE /api/players/[id]`.
 *
 * The row is found through the caller's own token, so RLS decides what exists:
 * **a player in another banker's game answers 404 exactly as one that does not
 * exist**, because telling them apart would need a check whose only job is to
 * reveal that a row is there. No 403, and no existence check (§8, ruled).
 *
 * A player carries a game, so both handlers load the game as well — it is the
 * second gate for ownership and the only place the game's status lives, which §8
 * and §9 rule 21 make the condition for every write here.
 */

type RouteContext = { params: Promise<{ id: string }> };

type HostedGame = Pick<GameRow, "id" | "status">;

/** The player, and the game it belongs to when that game is the caller's. */
type PlayerAndGame = { player: PlayerRow; game: HostedGame };

async function loadPlayerAndGame(
  supabase: Awaited<ReturnType<typeof createClient>>,
  playerId: string,
  hostId: string,
): Promise<PlayerAndGame | null> {
  const { data: players, error: playerError } = await supabase
    .from("players")
    .select("*")
    .eq("id", playerId)
    .limit(1)
    .overrideTypes<PlayerRow[], { merge: false }>();

  if (playerError) {
    throw playerError;
  }

  const player = players?.[0] ?? null;

  if (!player) {
    return null;
  }

  const { data: games, error: gameError } = await supabase
    .from("games")
    .select("id, status")
    .eq("id", player.game_id)
    .eq("host_id", hostId)
    .limit(1)
    .overrideTypes<HostedGame[], { merge: false }>();

  if (gameError) {
    throw gameError;
  }

  const game = games?.[0] ?? null;

  return game ? { player, game } : null;
}

export async function PATCH(request: Request, context: RouteContext) {
  const startedAt = Date.now();
  const { id } = await context.params;
  const { userId } = await auth();

  if (!userId) {
    logRoute("PATCH /api/players/[id]", 401, startedAt);
    return NextResponse.json(apiError("no_session", GAME_MESSAGES.noSession), {
      status: 401,
    });
  }

  if (!isUuid(id)) {
    logRoute("PATCH /api/players/[id]", 404, startedAt, "malformed id");
    return NextResponse.json(apiError("not_found", GAME_MESSAGES.playerNotFound), {
      status: 404,
    });
  }

  let body: unknown;

  try {
    body = await request.json();
  } catch {
    logRoute("PATCH /api/players/[id]", 400, startedAt, "unparseable");
    return NextResponse.json(apiError("validation", GAME_MESSAGES.badRequest), {
      status: 400,
    });
  }

  if (!isRecord(body)) {
    logRoute("PATCH /api/players/[id]", 400, startedAt, "not an object");
    return NextResponse.json(apiError("validation", GAME_MESSAGES.badRequest), {
      status: 400,
    });
  }

  const updates: {
    name?: string;
    token?: string;
    colour?: string;
    sort_order?: number;
    starting_balance?: number;
  } = {};

  if (Object.hasOwn(body, "name")) {
    const name = normalisePlayerName(body.name);

    if (name === null) {
      logRoute("PATCH /api/players/[id]", 400, startedAt, "name");
      return NextResponse.json(apiError("validation", GAME_MESSAGES.playerNameInvalid), {
        status: 400,
      });
    }

    updates.name = name;
  }

  if (Object.hasOwn(body, "token")) {
    if (!isValidToken(body.token)) {
      logRoute("PATCH /api/players/[id]", 400, startedAt, "token");
      return NextResponse.json(apiError("validation", GAME_MESSAGES.tokenInvalid), {
        status: 400,
      });
    }

    updates.token = body.token;
  }

  if (Object.hasOwn(body, "colour")) {
    if (!isValidColour(body.colour)) {
      logRoute("PATCH /api/players/[id]", 400, startedAt, "colour");
      return NextResponse.json(apiError("validation", GAME_MESSAGES.colourInvalid), {
        status: 400,
      });
    }

    updates.colour = body.colour;
  }

  if (Object.hasOwn(body, "sortOrder")) {
    if (!isValidSortOrder(body.sortOrder)) {
      logRoute("PATCH /api/players/[id]", 400, startedAt, "sort order");
      return NextResponse.json(apiError("validation", GAME_MESSAGES.sortOrderInvalid), {
        status: 400,
      });
    }

    updates.sort_order = body.sortOrder;
  }

  const wantsStartingBalance = Object.hasOwn(body, "startingBalance");

  // §9 rule 9: never trust an amount from the client. The screen parses it for
  // the banker's sake; this is where it counts.
  if (wantsStartingBalance) {
    if (!isValidStartingBalance(body.startingBalance)) {
      logRoute("PATCH /api/players/[id]", 400, startedAt, "starting balance");
      return NextResponse.json(
        apiError("validation", GAME_MESSAGES.startingBalanceInvalid),
        { status: 400 },
      );
    }

    updates.starting_balance = body.startingBalance;
  }

  if (Object.keys(updates).length === 0) {
    logRoute("PATCH /api/players/[id]", 400, startedAt, "nothing to change");
    return NextResponse.json(apiError("validation", GAME_MESSAGES.nothingToChange), {
      status: 400,
    });
  }

  const supabase = await createClient();

  let found: PlayerAndGame | null;

  try {
    found = await loadPlayerAndGame(supabase, id, userId);
  } catch (error) {
    const code = (error as { code?: string }).code;
    logRoute("PATCH /api/players/[id]", 500, startedAt, `pg=${code ?? "unknown"}`);
    return NextResponse.json(unexpectedFailure(), { status: 500 });
  }

  if (!found) {
    logRoute("PATCH /api/players/[id]", 404, startedAt, `player=${id}`);
    return NextResponse.json(apiError("not_found", GAME_MESSAGES.playerNotFound), {
      status: 404,
    });
  }

  // §9 rule 21: an ended game is read-only.
  if (found.game.status === "ended") {
    logRoute("PATCH /api/players/[id]", 409, startedAt, `player=${id} ended`);
    return NextResponse.json(apiError("conflict", GAME_MESSAGES.gameEnded), {
      status: 409,
    });
  }

  // §6.3: the starting balance is editable "before the game starts", and §8 puts
  // this one field in `setup` only.
  if (wantsStartingBalance && found.game.status !== "setup") {
    logRoute("PATCH /api/players/[id]", 409, startedAt, `player=${id} started`);
    return NextResponse.json(
      apiError("conflict", GAME_MESSAGES.startingBalanceOnlyInSetup),
      { status: 409 },
    );
  }

  const { data: updatedRows, error: updateError } = await supabase
    .from("players")
    .update(updates)
    .eq("id", id)
    .select("*")
    .overrideTypes<PlayerRow[], { merge: false }>();

  if (updateError) {
    // A name or a token already at this table is the database's unique
    // constraint, not a rule to re-implement (§7).
    if (updateError.code === "23505") {
      const taken = updateError.message?.includes("token")
        ? GAME_MESSAGES.tokenTaken
        : GAME_MESSAGES.playerNameTaken;

      logRoute("PATCH /api/players/[id]", 409, startedAt, `player=${id} taken`);
      return NextResponse.json(apiError("conflict", taken), { status: 409 });
    }

    if (updateError.code === "23514") {
      logRoute("PATCH /api/players/[id]", 400, startedAt, `player=${id} check`);
      return NextResponse.json(apiError("validation", GAME_MESSAGES.colourInvalid), {
        status: 400,
      });
    }

    logRoute("PATCH /api/players/[id]", 500, startedAt, `pg=${updateError.code}`);
    return NextResponse.json(unexpectedFailure(), { status: 500 });
  }

  const player = updatedRows?.[0] ?? null;

  if (!player) {
    logRoute("PATCH /api/players/[id]", 404, startedAt, `player=${id} vanished`);
    return NextResponse.json(apiError("not_found", GAME_MESSAGES.playerNotFound), {
      status: 404,
    });
  }

  // The balance comes from the view (§9 rule 5), which is why renaming is one
  // query more than it looks: the card the screen redraws carries a balance, and
  // a changed starting balance moves it.
  const { data: balances, error: balanceError } = await supabase
    .from("player_balances")
    .select("*")
    .eq("player_id", id)
    .limit(1)
    .overrideTypes<PlayerBalanceRow[], { merge: false }>();

  if (balanceError) {
    // The write itself landed; this is the read-back failing, and the message
    // says the server could not answer rather than blaming the caller. Retrying a
    // rename is safe.
    logRoute("PATCH /api/players/[id]", 500, startedAt, `pg=${balanceError.code}`);
    return NextResponse.json(unexpectedFailure(), { status: 500 });
  }

  const balance = balances?.[0];

  const card: PlayerCard = {
    ...player,
    balance: balance?.balance ?? player.starting_balance,
    is_negative: balance?.is_negative ?? false,
  };

  logRoute("PATCH /api/players/[id]", 200, startedAt, `player=${id}`);

  return NextResponse.json({ data: card } satisfies ApiResponse<PlayerCard>);
}

export async function DELETE(_request: Request, context: RouteContext) {
  const startedAt = Date.now();
  const { id } = await context.params;
  const { userId } = await auth();

  if (!userId) {
    logRoute("DELETE /api/players/[id]", 401, startedAt);
    return NextResponse.json(apiError("no_session", GAME_MESSAGES.noSession), {
      status: 401,
    });
  }

  if (!isUuid(id)) {
    logRoute("DELETE /api/players/[id]", 404, startedAt, "malformed id");
    return NextResponse.json(apiError("not_found", GAME_MESSAGES.playerNotFound), {
      status: 404,
    });
  }

  const supabase = await createClient();

  let found: PlayerAndGame | null;

  try {
    found = await loadPlayerAndGame(supabase, id, userId);
  } catch (error) {
    const code = (error as { code?: string }).code;
    logRoute("DELETE /api/players/[id]", 500, startedAt, `pg=${code ?? "unknown"}`);
    return NextResponse.json(unexpectedFailure(), { status: 500 });
  }

  if (!found) {
    logRoute("DELETE /api/players/[id]", 404, startedAt, `player=${id}`);
    return NextResponse.json(apiError("not_found", GAME_MESSAGES.playerNotFound), {
      status: 404,
    });
  }

  // §8 puts this route in `setup`, and §6.3 says a player with any ledger entry
  // stays: the ledger is append-only, so removing one would rewrite history.
  if (found.game.status !== "setup") {
    logRoute("DELETE /api/players/[id]", 409, startedAt, `player=${id} ${found.game.status}`);
    return NextResponse.json(apiError("conflict", GAME_MESSAGES.playerRemovalOnlyInSetup), {
      status: 409,
    });
  }

  const { count, error: countError } = await supabase
    .from("transactions")
    .select("id", { count: "exact", head: true })
    .eq("game_id", found.player.game_id)
    .or(`from_player_id.eq.${id},to_player_id.eq.${id}`);

  if (countError) {
    logRoute("DELETE /api/players/[id]", 500, startedAt, `pg=${countError.code}`);
    return NextResponse.json(unexpectedFailure(), { status: 500 });
  }

  if ((count ?? 0) > 0) {
    logRoute("DELETE /api/players/[id]", 409, startedAt, `player=${id} has history`);
    return NextResponse.json(apiError("conflict", GAME_MESSAGES.playerHasHistory), {
      status: 409,
    });
  }

  const { error: deleteError } = await supabase.from("players").delete().eq("id", id);

  if (deleteError) {
    logRoute("DELETE /api/players/[id]", 500, startedAt, `pg=${deleteError.code}`);
    return NextResponse.json(unexpectedFailure(), { status: 500 });
  }

  logRoute("DELETE /api/players/[id]", 204, startedAt, `player=${id}`);

  return new NextResponse(null, { status: 204 });
}
