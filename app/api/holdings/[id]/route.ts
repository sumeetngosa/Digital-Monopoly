import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";

import { GAME_MESSAGES, apiError, isUuid, logRoute, unexpectedFailure } from "@/lib/games";
import {
  HOLDING_MESSAGES,
  checkHoldingActionBody,
  readHoldingActionOutcome,
} from "@/lib/holdings";
import { checkGameStatus, rpcRefusal } from "@/lib/ledger";
import { createClient } from "@/lib/supabase/server";
import type {
  ApiResponse,
  GameRow,
  HoldingActionResult,
  HoldingRow,
} from "@/lib/types";

/**
 * §8 `POST /api/holdings/[id]` — one action on an owned space: build a house or a
 * hotel, sell either, mortgage or redeem (§2 steps 13–14, §6.7).
 *
 * **The rules are the function's.** `apply_holding_action` takes the game's and
 * the holding's row locks, re-reads the game's status and the caller's `sub`,
 * refuses a stale `version` with 409, applies §6.7's legality checks, reads the
 * board's own amount and writes the ledger row. The route repeats none of those
 * checks: it parses §8's body, resolves the holding's game to refuse a space that
 * is not the caller's, and maps the function's SQLSTATEs.
 *
 * **The body is `{ action, version }`** and has no amount. A build, a sell, a
 * mortgage and a redeem all move the printed number (§9 rule 4), and the version
 * is the row the screen saw (§9 rule 10) — a stale one is a 409, never a silent
 * overwrite.
 */

type RouteContext = { params: Promise<{ id: string }> };

type HostedGame = Pick<GameRow, "id" | "status">;
type HoldingRef = Pick<HoldingRow, "id" | "game_id">;

const ROUTE = "POST /api/holdings/[id]";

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

  const action = checkHoldingActionBody(raw);

  if (!action.allowed) {
    logRoute(ROUTE, 400, startedAt, "body");
    return NextResponse.json(apiError(action.code, action.message), { status: 400 });
  }

  const supabase = await createClient();

  // Resolve the holding's game. RLS answers only for the caller's own games, so
  // another banker's holding is indistinguishable from one that does not exist.
  const { data: holdings, error: holdingError } = await supabase
    .from("holdings")
    .select("id, game_id")
    .eq("id", id)
    .limit(1)
    .overrideTypes<HoldingRef[], { merge: false }>();

  if (holdingError) {
    logRoute(ROUTE, 500, startedAt, `pg=${holdingError.code}`);
    return NextResponse.json(unexpectedFailure(), { status: 500 });
  }

  const holding = holdings?.[0] ?? null;

  if (!holding) {
    logRoute(ROUTE, 404, startedAt, `holding=${id}`);
    return NextResponse.json(apiError("not_found", HOLDING_MESSAGES.notFound), {
      status: 404,
    });
  }

  const { data: games, error: gameError } = await supabase
    .from("games")
    .select("id, status")
    .eq("id", holding.game_id)
    .eq("host_id", userId)
    .limit(1)
    .overrideTypes<HostedGame[], { merge: false }>();

  if (gameError) {
    logRoute(ROUTE, 500, startedAt, `pg=${gameError.code}`);
    return NextResponse.json(unexpectedFailure(), { status: 500 });
  }

  const game = games?.[0] ?? null;

  if (!game) {
    logRoute(ROUTE, 404, startedAt, `game=${holding.game_id}`);
    return NextResponse.json(apiError("not_found", GAME_MESSAGES.gameNotFound), {
      status: 404,
    });
  }

  const statusCheck = checkGameStatus(game.status);

  if (!statusCheck.allowed) {
    logRoute(ROUTE, 409, startedAt, `game=${game.id} ${game.status}`);
    return NextResponse.json(apiError(statusCheck.code, statusCheck.message), {
      status: 409,
    });
  }

  // One call, one transaction: legality, the board's amount, the ledger row and
  // the new holding are the function's (§9 rules 10–12).
  const { data, error } = await supabase.rpc("apply_holding_action", {
    p_game_id: game.id,
    p_holding_id: id,
    p_action: action.body.action,
    p_version: action.body.version,
  });

  if (error) {
    const refusal = rpcRefusal(error, {
      notFound: HOLDING_MESSAGES.notFound,
      notActive: HOLDING_MESSAGES.gameNotActive,
      refused: HOLDING_MESSAGES.actionRefused,
    });

    logRoute(
      ROUTE,
      refusal.status,
      startedAt,
      `game=${game.id} holding=${id} pg=${error.code ?? "unknown"}`,
    );

    return NextResponse.json(apiError(refusal.code, refusal.message), {
      status: refusal.status,
    });
  }

  const result = readHoldingActionOutcome(data);

  if (!result) {
    logRoute(ROUTE, 500, startedAt, "rpc shape");
    return NextResponse.json(unexpectedFailure(), { status: 500 });
  }

  logRoute(ROUTE, 201, startedAt, `game=${game.id} holding=${id}`);

  return NextResponse.json(
    { data: result } satisfies ApiResponse<HoldingActionResult>,
    { status: 201 },
  );
}
