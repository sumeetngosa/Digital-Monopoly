import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";

import { GAME_MESSAGES, apiError, isUuid, logRoute, unexpectedFailure } from "@/lib/games";
import {
  BANKRUPTCY_MESSAGES,
  checkBankruptcyBody,
  checkGameStatus,
  readBankruptcyOutcome,
  rpcRefusal,
} from "@/lib/ledger";
import { createClient } from "@/lib/supabase/server";
import type {
  ApiResponse,
  BankruptcyResult,
  GameRow,
  PlayerBalanceRow,
} from "@/lib/types";

/**
 * §8 `POST /api/games/[id]/bankruptcy` — one player going out (§2 step 16, §6.9).
 *
 * **The whole operation is the function's** (§9 rule 11): `bankrupt_player`
 * takes the game's row lock, re-reads the game's status and the caller's `sub`
 * inside its own transaction, checks the player and the creditor, writes the
 * cash as a `bankruptcy` row (the creditor paying the shortfall when the balance
 * is negative and the creditor is a player), moves every space with its houses,
 * marks the player out, and puts all of it in one batch. There is no state in
 * which the cash has moved and the property has not.
 *
 * **The client sends ids and a key.** No amount and no property list: both are
 * the ledger's and the holdings' (§9 rule 4). The body is `{ playerId,
 * creditorPlayerId, idempotencyKey }`, and a null creditor is the bank.
 *
 * The route's own checks are §8's codes and the table's words — session, the
 * game id, the body, the game's host and `active` state — and then the
 * function's SQLSTATEs mapped the way every other money route maps them. It
 * repeats no rule: it does not count holdings, it does not move money, and it
 * does not decide what a creditor absorbs.
 */

type RouteContext = { params: Promise<{ id: string }> };

type HostedGame = Pick<GameRow, "id" | "status">;

const ROUTE = "POST /api/games/[id]/bankruptcy";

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

  const bankruptcy = checkBankruptcyBody(raw);

  if (!bankruptcy.allowed) {
    logRoute(ROUTE, 400, startedAt, "body");
    return NextResponse.json(apiError(bankruptcy.code, bankruptcy.message), {
      status: 400,
    });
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

  // One call, one transaction: the cash row, every holding and the player's
  // status are the function's (§2 step 16, §9 rules 11 and 13).
  const { data, error } = await supabase.rpc("bankrupt_player", {
    p_game_id: id,
    p_player_id: bankruptcy.body.playerId,
    p_creditor_player_id: bankruptcy.body.creditorPlayerId,
    p_idempotency_key: bankruptcy.body.idempotencyKey,
  });

  if (error) {
    const refusal = rpcRefusal(error, {
      notFound: BANKRUPTCY_MESSAGES.notFound,
      notActive: BANKRUPTCY_MESSAGES.notActive,
      refused: BANKRUPTCY_MESSAGES.refused,
    });

    logRoute(
      ROUTE,
      refusal.status,
      startedAt,
      `game=${id} player=${bankruptcy.body.playerId} pg=${error.code ?? "unknown"}`,
    );

    return NextResponse.json(apiError(refusal.code, refusal.message), {
      status: refusal.status,
    });
  }

  const outcome = readBankruptcyOutcome(data, {
    gameId: id,
    playerId: bankruptcy.body.playerId,
    creditorPlayerId: bankruptcy.body.creditorPlayerId,
    idempotencyKey: bankruptcy.body.idempotencyKey,
  });

  if (!outcome) {
    logRoute(ROUTE, 500, startedAt, "rpc shape");
    return NextResponse.json(unexpectedFailure(), { status: 500 });
  }

  // §9 rule 5: the balance is the view's, read here rather than taken from the
  // function's copy, so every route answers a balance from the same place.
  const { data: balances, error: balanceError } = await supabase
    .from("player_balances")
    .select("*")
    .eq("game_id", id)
    .overrideTypes<PlayerBalanceRow[], { merge: false }>();

  if (balanceError) {
    // The write landed; this is the read-back failing. A retry is safe for a
    // bankruptcy that moved cash — the function answers with its batch — and a
    // bankruptcy that moved none is already refused as "out", which the screen
    // can show.
    logRoute(ROUTE, 500, startedAt, `pg=${balanceError.code}`);
    return NextResponse.json(unexpectedFailure(), { status: 500 });
  }

  const result: BankruptcyResult = {
    transactions: outcome.transactions,
    holdings: outcome.holdings,
    balances: balances ?? [],
  };

  // **Always 200, never 201.** The function knows whether this key has been
  // seen: a repeat returns the batch it wrote the first time and writes nothing.
  // The route cannot tell the two apart without deriving the batch id itself,
  // and a second derivation in TypeScript is the mistake this route does not
  // make — so it does not claim to know which happened. The collect route, for
  // the same reason, is always 200.
  logRoute(
    ROUTE,
    200,
    startedAt,
    `game=${id} player=${bankruptcy.body.playerId} rows=${outcome.transactions.length}`,
  );

  return NextResponse.json({ data: result } satisfies ApiResponse<BankruptcyResult>);
}
