import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";

import { GAME_MESSAGES, apiError, isUuid, logRoute, unexpectedFailure } from "@/lib/games";
import { checkGameStatus, rpcRefusal } from "@/lib/ledger";
import { RENT_MESSAGES, checkRentBody, readRentResult } from "@/lib/rent";
import { createClient } from "@/lib/supabase/server";
import type { ApiResponse, GameRow, RentResult } from "@/lib/types";

/**
 * §8 `POST /api/games/[id]/rent` — charge the rent on an owned space (§2 step 12,
 * §6.8).
 *
 * **The rent never comes through here.** The body is `{ holdingId,
 * payerPlayerId, diceTotal?, idempotencyKey }` (§8) and has no amount. The
 * amount is worked out inside `charge_rent` from `board_spaces` and `holdings`
 * (§9 rule 4, §9 rule 12); a number in the request has nowhere to go.
 *
 * **The write is the function's, all of it** (§9 rule 11): it takes the game's,
 * the holding's and both players' row locks, re-reads the game's status and the
 * caller's `sub` inside its own transaction, refuses an unowned, mortgaged or
 * self-paid space and an out player, works the amount out, and writes one `rent`
 * row from the payer to the owner. The route does not compute a rent and does not
 * write a transaction row itself.
 *
 * The checks before the function are for §8's codes and the table's words: a
 * signed-out caller is a 401 before the database, a game that is not the
 * caller's is the same 404 as one that does not exist, and a game that is not
 * active is a 409. The function is the authority for everything else, including
 * the cases that race with another write and a replayed key, which is a 409.
 */

type RouteContext = { params: Promise<{ id: string }> };

type HostedGame = Pick<GameRow, "id" | "status">;

const ROUTE = "POST /api/games/[id]/rent";

export async function POST(request: Request, context: RouteContext) {
  const startedAt = Date.now();
  const { id } = await context.params;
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

  let raw: unknown;

  try {
    raw = await request.json();
  } catch {
    logRoute(ROUTE, 400, startedAt, "unparseable");
    return NextResponse.json(apiError("validation", GAME_MESSAGES.badRequest), {
      status: 400,
    });
  }

  const rent = checkRentBody(raw);

  if (!rent.allowed) {
    logRoute(ROUTE, 400, startedAt, "body");
    return NextResponse.json(apiError(rent.code, rent.message), { status: 400 });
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

  // The one path that charges rent: the function reads the board and the
  // holdings, checks the rule, writes the row and returns the working, all or
  // none. `p_dice_total` is null for a street or a railroad; the function reads
  // it only for a utility.
  const { data, error } = await supabase.rpc("charge_rent", {
    p_game_id: id,
    p_holding_id: rent.body.holdingId,
    p_payer_player_id: rent.body.payerPlayerId,
    p_dice_total: rent.body.diceTotal ?? null,
    p_idempotency_key: rent.body.idempotencyKey,
  });

  if (error) {
    const refusal = rpcRefusal(error, {
      notFound: RENT_MESSAGES.notFound,
      notActive: RENT_MESSAGES.gameNotActive,
      refused: RENT_MESSAGES.refused,
    });

    logRoute(
      ROUTE,
      refusal.status,
      startedAt,
      `game=${id} holding=${rent.body.holdingId} pg=${error.code ?? "unknown"}`,
    );

    return NextResponse.json(apiError(refusal.code, refusal.message), {
      status: refusal.status,
    });
  }

  const result = readRentResult(data, id);

  if (!result) {
    logRoute(ROUTE, 500, startedAt, "rpc shape");
    return NextResponse.json(unexpectedFailure(), { status: 500 });
  }

  // 201: a row was created. A replayed key is the function's 409, so a success
  // here is always the first charge with that key.
  logRoute(ROUTE, 201, startedAt, `game=${id} holding=${rent.body.holdingId}`);

  return NextResponse.json(
    { data: result } satisfies ApiResponse<RentResult>,
    { status: 201 },
  );
}
