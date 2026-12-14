import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";

import { GAME_MESSAGES, apiError, isUuid, logRoute, unexpectedFailure } from "@/lib/games";
import {
  HOLDING_MESSAGES,
  checkBuyBody,
  readHoldingActionResult,
} from "@/lib/holdings";
import { checkGameStatus, rpcRefusal } from "@/lib/ledger";
import { createClient } from "@/lib/supabase/server";
import type { ApiResponse, GameRow, HoldingActionResult } from "@/lib/types";

/**
 * §8 `POST /api/games/[id]/holdings/[holdingId]` — buy the space from the board.
 *
 * **The price never comes through here.** The body is `{ action: "buy", playerId }`
 * and nothing else (§8); the amount is `board_spaces.price`, read inside the
 * function (§9 rule 4). A number in the request has nowhere to go.
 *
 * **The write is the function's, all of it** (§9 rules 10–12): `buy_holding`
 * takes the game's row lock and the holding's, re-reads the game's status and the
 * caller's `sub` inside its own transaction, refuses an owned space and a player
 * who is out, reads the printed price, writes one `buy_property` row and sets the
 * owner. The route does not write a holding or a transaction row itself.
 *
 * The checks before the function are for §8's codes and the table's words: a
 * signed-out caller is a 401 before the database, a game that is not the
 * caller's is the same 404 as one that does not exist, and a game that is not
 * active is a 409. The function is the authority for everything else, including
 * the cases that race with another write.
 */

type RouteContext = { params: Promise<{ id: string; holdingId: string }> };

type HostedGame = Pick<GameRow, "id" | "status">;

const ROUTE = "POST /api/games/[id]/holdings/[holdingId]";

export async function POST(request: Request, context: RouteContext) {
  const startedAt = Date.now();
  const { id, holdingId } = await context.params;
  const { userId } = await auth();

  if (!userId) {
    logRoute(ROUTE, 401, startedAt);
    return NextResponse.json(apiError("no_session", GAME_MESSAGES.noSession), {
      status: 401,
    });
  }

  if (!isUuid(id)) {
    logRoute(ROUTE, 404, startedAt, "malformed game id");
    return NextResponse.json(apiError("not_found", GAME_MESSAGES.gameNotFound), {
      status: 404,
    });
  }

  if (!isUuid(holdingId)) {
    logRoute(ROUTE, 404, startedAt, "malformed holding id");
    return NextResponse.json(apiError("not_found", HOLDING_MESSAGES.notFound), {
      status: 404,
    });
  }

  let raw: unknown;

  try {
    raw = await request.json();
  } catch {
    logRoute(ROUTE, 400, startedAt, "unparseable");
    return NextResponse.json(apiError("validation", GAME_MESSAGES.badRequest), {
      status: 400,
    });
  }

  const buy = checkBuyBody(raw);

  if (!buy.allowed) {
    logRoute(ROUTE, 400, startedAt, "body");
    return NextResponse.json(apiError(buy.code, buy.message), { status: 400 });
  }

  const supabase = await createClient();

  const { data: games, error: gameError } = await supabase
    .from("games")
    .select("id, status")
    .eq("id", id)
    .eq("host_id", userId)
    .limit(1)
    .overrideTypes<HostedGame[], { merge: false }>();

  if (gameError) {
    logRoute(ROUTE, 500, startedAt, `pg=${gameError.code}`);
    return NextResponse.json(unexpectedFailure(), { status: 500 });
  }

  const game = games?.[0] ?? null;

  if (!game) {
    // The same answer as a game that does not exist: a 404 never says whether
    // somebody else's game is there (§8).
    logRoute(ROUTE, 404, startedAt, `game=${id}`);
    return NextResponse.json(apiError("not_found", GAME_MESSAGES.gameNotFound), {
      status: 404,
    });
  }

  const statusCheck = checkGameStatus(game.status);

  if (!statusCheck.allowed) {
    logRoute(ROUTE, 409, startedAt, `game=${id} ${game.status}`);
    return NextResponse.json(apiError(statusCheck.code, statusCheck.message), {
      status: 409,
    });
  }

  // The one path that buys: the function reads the price, locks the holding,
  // checks the buyer, writes the row and assigns the space, all or none.
  const { data, error } = await supabase.rpc("buy_holding", {
    p_game_id: id,
    p_holding_id: holdingId,
    p_player_id: buy.body.playerId,
  });

  if (error) {
    const refusal = rpcRefusal(error, {
      notFound: HOLDING_MESSAGES.notFound,
      notActive: HOLDING_MESSAGES.gameNotActive,
      refused: HOLDING_MESSAGES.buyRefused,
    });

    logRoute(
      ROUTE,
      refusal.status,
      startedAt,
      `game=${id} holding=${holdingId} pg=${error.code ?? "unknown"}`,
    );

    return NextResponse.json(apiError(refusal.code, refusal.message), {
      status: refusal.status,
    });
  }

  const result = readHoldingActionResult(data);

  if (!result) {
    logRoute(ROUTE, 500, startedAt, "rpc shape");
    return NextResponse.json(unexpectedFailure(), { status: 500 });
  }

  // 201: a row was created. A repeat is the function's 409, so a success here is
  // always the first buy of that space.
  logRoute(ROUTE, 201, startedAt, `game=${id} holding=${holdingId}`);

  return NextResponse.json(
    { data: result } satisfies ApiResponse<HoldingActionResult>,
    { status: 201 },
  );
}
