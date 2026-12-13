import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";

import {
  GAME_MESSAGES,
  apiError,
  checkStatusChange,
  isGameStatus,
  isRecord,
  isUuid,
  logRoute,
  normaliseGameName,
  unexpectedFailure,
} from "@/lib/games";
import { createClient } from "@/lib/supabase/server";
import {
  RECENT_TRANSACTION_LIMIT,
} from "@/lib/games";
import type {
  ApiResponse,
  BoardSpaceRow,
  GameDetail,
  GameRow,
  HoldingRow,
  PlayerBalanceRow,
  PlayerCard,
  PlayerRow,
  TransactionRow,
} from "@/lib/types";

/**
 * §8 `GET`, `PATCH` and `DELETE /api/games/[id]`.
 *
 * Every handler checks the session first (§9 rule 17) and every query carries the
 * caller's own token, so RLS decides what this file may see (§9 rule 1). An id
 * from the request never implies permission: it is only ever used together with
 * the caller's `host_id`.
 *
 * **A note on 403 and 404.** §8 lists both "not your game" (403) and "missing"
 * (404), but with the caller's own token the two are indistinguishable: RLS makes
 * another banker's row invisible, so a foreign game and a game that does not
 * exist both read as nothing. Distinguishing them would mean reading with the
 * service key, which §11 reserves for the webhook and migrations and which
 * bypasses RLS — the opposite of what a route should hold. So both answer **404,
 * "That game is not here."**, which leaks nothing. Flagged in the PR.
 */

type RouteContext = { params: Promise<{ id: string }> };

/** The holdings query, with the space each holding is for (§6.7). */
type HoldingRowWithSpace = HoldingRow & { space: BoardSpaceRow };

export async function GET(_request: Request, context: RouteContext) {
  const startedAt = Date.now();
  const { id } = await context.params;
  const { userId } = await auth();

  if (!userId) {
    logRoute("GET /api/games/[id]", 401, startedAt);
    return NextResponse.json(apiError("no_session", GAME_MESSAGES.noSession), {
      status: 401,
    });
  }

  if (!isUuid(id)) {
    logRoute("GET /api/games/[id]", 404, startedAt, "malformed id");
    return NextResponse.json(apiError("not_found", GAME_MESSAGES.gameNotFound), {
      status: 404,
    });
  }

  const supabase = await createClient();

  const { data: games, error: gameError } = await supabase
    .from("games")
    .select("*")
    .eq("id", id)
    .eq("host_id", userId)
    .limit(1)
    .overrideTypes<GameRow[], { merge: false }>();

  const game = games?.[0] ?? null;

  if (gameError) {
    logRoute("GET /api/games/[id]", 500, startedAt, `pg=${gameError.code}`);
    return NextResponse.json(unexpectedFailure(), { status: 500 });
  }

  if (!game) {
    logRoute("GET /api/games/[id]", 404, startedAt, `game=${id}`);
    return NextResponse.json(apiError("not_found", GAME_MESSAGES.gameNotFound), {
      status: 404,
    });
  }

  // Everything the table needs, in four reads the screen can rely on (§8): the
  // players, their balances **from the view** — never a stored number (§9 rule
  // 5) — the holdings joined to their spaces, and the last 50 ledger rows.
  const [playersResult, balancesResult, holdingsResult, transactionsResult] =
    await Promise.all([
      supabase
        .from("players")
        .select("*")
        .eq("game_id", id)
        .order("sort_order", { ascending: true })
        .overrideTypes<PlayerRow[], { merge: false }>(),
      supabase
        .from("player_balances")
        .select("*")
        .eq("game_id", id)
        .overrideTypes<PlayerBalanceRow[], { merge: false }>(),
      // One foreign-key path runs between these two tables —
      // `holdings.space_id -> board_spaces.id` — so this embed needs no
      // relationship named. Audited in P2T-T06 with the game/players pair in
      // mind, where two paths run and a bare embed is refused outright.
      supabase
        .from("holdings")
        .select("*, space:board_spaces(*)")
        .eq("game_id", id)
        .overrideTypes<HoldingRowWithSpace[], { merge: false }>(),
      supabase
        .from("transactions")
        .select("*")
        .eq("game_id", id)
        .order("created_at", { ascending: false })
        .limit(RECENT_TRANSACTION_LIMIT)
        .overrideTypes<TransactionRow[], { merge: false }>(),
    ]);

  const failure =
    playersResult.error ??
    balancesResult.error ??
    holdingsResult.error ??
    transactionsResult.error;

  if (failure) {
    logRoute("GET /api/games/[id]", 500, startedAt, `pg=${failure.code}`);
    return NextResponse.json(unexpectedFailure(), { status: 500 });
  }

  const balances = new Map(
    (balancesResult.data ?? []).map((row) => [row.player_id, row]),
  );

  const players: PlayerCard[] = (playersResult.data ?? []).map((player) => ({
    ...player,
    balance: balances.get(player.id)?.balance ?? player.starting_balance,
    is_negative: balances.get(player.id)?.is_negative ?? false,
  }));

  // §6.7 orders the ledger by position on the board; the space is embedded, so
  // the order is applied here rather than in the query.
  const holdings = [...(holdingsResult.data ?? [])].sort(
    (a, b) => a.space.space_index - b.space.space_index,
  );

  const detail: GameDetail = {
    game,
    players,
    holdings,
    transactions: transactionsResult.data ?? [],
  };

  logRoute("GET /api/games/[id]", 200, startedAt, `game=${id}`);

  return NextResponse.json({ data: detail } satisfies ApiResponse<GameDetail>);
}

export async function PATCH(request: Request, context: RouteContext) {
  const startedAt = Date.now();
  const { id } = await context.params;
  const { userId } = await auth();

  if (!userId) {
    logRoute("PATCH /api/games/[id]", 401, startedAt);
    return NextResponse.json(apiError("no_session", GAME_MESSAGES.noSession), {
      status: 401,
    });
  }

  if (!isUuid(id)) {
    logRoute("PATCH /api/games/[id]", 404, startedAt, "malformed id");
    return NextResponse.json(apiError("not_found", GAME_MESSAGES.gameNotFound), {
      status: 404,
    });
  }

  let body: unknown;

  try {
    body = await request.json();
  } catch {
    logRoute("PATCH /api/games/[id]", 400, startedAt, "unparseable");
    return NextResponse.json(apiError("validation", GAME_MESSAGES.badRequest), {
      status: 400,
    });
  }

  if (!isRecord(body)) {
    logRoute("PATCH /api/games/[id]", 400, startedAt, "not an object");
    return NextResponse.json(apiError("validation", GAME_MESSAGES.badRequest), {
      status: 400,
    });
  }

  // `null` is a meaningful value for the winner, so presence is checked rather
  // than truthiness.
  const wantsName = Object.hasOwn(body, "name");
  const wantsStatus = Object.hasOwn(body, "status");
  const wantsWinner = Object.hasOwn(body, "winnerPlayerId");

  const updates: { name?: string; status?: GameRow["status"]; winner_player_id?: string | null } =
    {};

  if (wantsName) {
    const name = normaliseGameName(body.name);

    if (name === null) {
      logRoute("PATCH /api/games/[id]", 400, startedAt, "name");
      return NextResponse.json(apiError("validation", GAME_MESSAGES.nameInvalid), {
        status: 400,
      });
    }

    updates.name = name;
  }

  if (wantsStatus) {
    if (!isGameStatus(body.status)) {
      logRoute("PATCH /api/games/[id]", 400, startedAt, "status");
      return NextResponse.json(apiError("validation", GAME_MESSAGES.statusInvalid), {
        status: 400,
      });
    }

    updates.status = body.status;
  }

  if (wantsWinner) {
    const winner = body.winnerPlayerId;

    if (winner === null) {
      updates.winner_player_id = null;
    } else if (isUuid(winner)) {
      updates.winner_player_id = winner;
    } else {
      logRoute("PATCH /api/games/[id]", 400, startedAt, "winner");
      return NextResponse.json(apiError("validation", GAME_MESSAGES.winnerInvalid), {
        status: 400,
      });
    }
  }

  if (Object.keys(updates).length === 0) {
    logRoute("PATCH /api/games/[id]", 400, startedAt, "nothing to change");
    return NextResponse.json(apiError("validation", GAME_MESSAGES.nothingToChange), {
      status: 400,
    });
  }

  const supabase = await createClient();

  const { data: games, error: gameError } = await supabase
    .from("games")
    .select("*")
    .eq("id", id)
    .eq("host_id", userId)
    .limit(1)
    .overrideTypes<GameRow[], { merge: false }>();

  const game = games?.[0] ?? null;

  if (gameError) {
    logRoute("PATCH /api/games/[id]", 500, startedAt, `pg=${gameError.code}`);
    return NextResponse.json(unexpectedFailure(), { status: 500 });
  }

  if (!game) {
    logRoute("PATCH /api/games/[id]", 404, startedAt, `game=${id}`);
    return NextResponse.json(apiError("not_found", GAME_MESSAGES.gameNotFound), {
      status: 404,
    });
  }

  // §9 rule 21: an ended game is read-only, and the message says so plainly.
  if (game.status === "ended") {
    logRoute("PATCH /api/games/[id]", 409, startedAt, `game=${id} ended`);
    return NextResponse.json(apiError("conflict", GAME_MESSAGES.gameEnded), {
      status: 409,
    });
  }

  if (updates.status !== undefined) {
    const change = checkStatusChange(game.status, updates.status);

    if (!change.allowed) {
      logRoute("PATCH /api/games/[id]", 409, startedAt, `game=${id} ${game.status}`);
      return NextResponse.json(apiError(change.code, change.message), { status: 409 });
    }
  }

  // A winner only exists on an ended game (§7), and has to be somebody at this
  // table.
  if (updates.winner_player_id != null) {
    if (updates.status !== "ended") {
      logRoute("PATCH /api/games/[id]", 409, startedAt, `game=${id} winner early`);
      return NextResponse.json(apiError("conflict", GAME_MESSAGES.winnerNeedsEnded), {
        status: 409,
      });
    }

    const { data: winners, error: winnerError } = await supabase
      .from("players")
      .select("id")
      .eq("id", updates.winner_player_id)
      .eq("game_id", id)
      .limit(1)
      .overrideTypes<{ id: string }[], { merge: false }>();

    const winner = winners?.[0] ?? null;

    if (winnerError) {
      logRoute("PATCH /api/games/[id]", 500, startedAt, `pg=${winnerError.code}`);
      return NextResponse.json(unexpectedFailure(), { status: 500 });
    }

    if (!winner) {
      logRoute("PATCH /api/games/[id]", 422, startedAt, `game=${id} winner`);
      return NextResponse.json(apiError("rule_refused", GAME_MESSAGES.winnerNotAtTable), {
        status: 422,
      });
    }
  }

  // **Starting is one step, and it is a function's step.** Seeding the holdings
  // and moving the game to `active` are the same act, and neither order works
  // from here: the holdings may be written only while the game is `active` (§7),
  // so seeding first is refused outright, and flipping the status first is two
  // writes that can leave an active game with no property at all.
  //
  // `public.start_game` does both inside one transaction, takes the game's row
  // lock so two starts cannot both find `setup`, and is refused for a game that
  // is not in `setup`. §9 rule 11 asks exactly this of a multi-row write.
  if (updates.status === "active") {
    const { error: startError } = await supabase.rpc("start_game", { p_game_id: id });

    if (startError) {
      return refuseStart(startError, startedAt, id);
    }

    // Read back through the same typed query that found it: the function returns
    // nothing rather than a shape this client cannot type.
    const { data: startedRows, error: readError } = await supabase
      .from("games")
      .select("*")
      .eq("id", id)
      .eq("host_id", userId)
      .limit(1)
      .overrideTypes<GameRow[], { merge: false }>();

    const started = startedRows?.[0] ?? null;

    if (readError || !started) {
      logRoute("PATCH /api/games/[id]", 500, startedAt, `pg=${readError?.code ?? "no row"}`);
      return NextResponse.json(unexpectedFailure(), { status: 500 });
    }

    logRoute("PATCH /api/games/[id]", 200, startedAt, `game=${id} started`);

    return NextResponse.json({ data: started } satisfies ApiResponse<GameRow>);
  }

  // Renames and endings, which are one row each. Starting never reaches here: it
  // is the function above, status and property together.
  const { data: updatedRows, error: updateError } = await supabase
    .from("games")
    .update({
      ...updates,
      ...(updates.status === "ended" ? { ended_at: new Date().toISOString() } : {}),
    })
    .eq("id", id)
    .eq("host_id", userId)
    .select("*")
    .overrideTypes<GameRow[], { merge: false }>();

  const updated = updatedRows?.[0] ?? null;

  if (updateError) {
    logRoute("PATCH /api/games/[id]", 500, startedAt, `pg=${updateError.code}`);
    return NextResponse.json(unexpectedFailure(), { status: 500 });
  }

  if (!updated) {
    // The game was read a moment ago, so matching no row here means it is gone.
    logRoute("PATCH /api/games/[id]", 404, startedAt, `game=${id} vanished`);
    return NextResponse.json(apiError("not_found", GAME_MESSAGES.gameNotFound), {
      status: 404,
    });
  }

  logRoute("PATCH /api/games/[id]", 200, startedAt, `game=${id}`);

  return NextResponse.json({ data: updated } satisfies ApiResponse<GameRow>);
}

/**
 * `public.start_game`'s own refusals, as §8's codes: 42501 not the caller's game,
 * P0002 no such game, 55000 not in `setup` (already started, or ended), P0001 a
 * board with nothing to seed, 22023 a missing argument.
 */
function refuseStart(
  error: { code?: string; message?: string },
  startedAt: number,
  gameId: string,
): NextResponse {
  const detail = `pg=${error.code ?? "unknown"}`;

  if (error.code === "42501" || error.code === "P0002") {
    logRoute("PATCH /api/games/[id]", 404, startedAt, `game=${gameId} ${detail}`);
    return NextResponse.json(apiError("not_found", GAME_MESSAGES.gameNotFound), {
      status: 404,
    });
  }

  if (error.code === "55000") {
    logRoute("PATCH /api/games/[id]", 409, startedAt, `game=${gameId} ${detail}`);
    return NextResponse.json(apiError("conflict", GAME_MESSAGES.alreadyActive), {
      status: 409,
    });
  }

  if (error.code === "P0001" || error.code === "22023") {
    logRoute("PATCH /api/games/[id]", 422, startedAt, `game=${gameId} ${detail}`);
    return NextResponse.json(
      apiError("rule_refused", error.message ?? GAME_MESSAGES.invalidTransition),
      { status: 422 },
    );
  }

  logRoute("PATCH /api/games/[id]", 500, startedAt, `game=${gameId} ${detail}`);
  return NextResponse.json(unexpectedFailure(), { status: 500 });
}

export async function DELETE(_request: Request, context: RouteContext) {
  const startedAt = Date.now();
  const { id } = await context.params;
  const { userId } = await auth();

  if (!userId) {
    logRoute("DELETE /api/games/[id]", 401, startedAt);
    return NextResponse.json(apiError("no_session", GAME_MESSAGES.noSession), {
      status: 401,
    });
  }

  if (!isUuid(id)) {
    logRoute("DELETE /api/games/[id]", 404, startedAt, "malformed id");
    return NextResponse.json(apiError("not_found", GAME_MESSAGES.gameNotFound), {
      status: 404,
    });
  }

  const supabase = await createClient();

  const { data: games, error: gameError } = await supabase
    .from("games")
    .select("id")
    .eq("id", id)
    .eq("host_id", userId)
    .limit(1)
    .overrideTypes<{ id: string }[], { merge: false }>();

  const game = games?.[0] ?? null;

  if (gameError) {
    logRoute("DELETE /api/games/[id]", 500, startedAt, `pg=${gameError.code}`);
    return NextResponse.json(unexpectedFailure(), { status: 500 });
  }

  if (!game) {
    logRoute("DELETE /api/games/[id]", 404, startedAt, `game=${id}`);
    return NextResponse.json(apiError("not_found", GAME_MESSAGES.gameNotFound), {
      status: 404,
    });
  }

  // §8: refused once the game has any transaction. The ledger is append-only, so
  // a game with history is the record and is not deletable.
  const { count, error: countError } = await supabase
    .from("transactions")
    .select("id", { count: "exact", head: true })
    .eq("game_id", id);

  if (countError) {
    logRoute("DELETE /api/games/[id]", 500, startedAt, `pg=${countError.code}`);
    return NextResponse.json(unexpectedFailure(), { status: 500 });
  }

  if ((count ?? 0) > 0) {
    logRoute("DELETE /api/games/[id]", 409, startedAt, `game=${id} has history`);
    return NextResponse.json(apiError("conflict", GAME_MESSAGES.deleteWithHistory), {
      status: 409,
    });
  }

  const { error: deleteError } = await supabase
    .from("games")
    .delete()
    .eq("id", id)
    .eq("host_id", userId);

  if (deleteError) {
    logRoute("DELETE /api/games/[id]", 500, startedAt, `pg=${deleteError.code}`);
    return NextResponse.json(unexpectedFailure(), { status: 500 });
  }

  logRoute("DELETE /api/games/[id]", 204, startedAt, `game=${id}`);

  return new NextResponse(null, { status: 204 });
}
