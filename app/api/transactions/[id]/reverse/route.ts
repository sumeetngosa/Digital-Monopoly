import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";

import { GAME_MESSAGES, apiError, isUuid, logRoute, unexpectedFailure } from "@/lib/games";
import {
  REVERSAL_MESSAGES,
  checkReverseBody,
  readReverseResult,
  rpcRefusal,
} from "@/lib/ledger";
import { createClient } from "@/lib/supabase/server";
import type { ApiResponse, PlayerBalanceRow, TransactionResult } from "@/lib/types";

/**
 * §8 `POST /api/transactions/[id]/reverse` — one correction on the ledger (§6.6).
 *
 * **The write is the function's, all of it** (§9 rules 6, 7, 11):
 * `reverse_transaction` finds the row's game, locks it and re-reads the host
 * and `active` status inside its own transaction, locks the original, refuses a
 * reversal of a reversal and an already-reversed row, and writes one `reversal`
 * row per original — the whole batch when the original belongs to one — with the
 * ends swapped and the amount unchanged. The route does not compute an opposite
 * and does not write a row itself.
 *
 * **The body is `{ idempotencyKey }`.** The entry to reverse is the path's, and
 * no amount is accepted: the opposite is whatever the original says (§6.6).
 *
 * The checks before the function are §8's codes: a signed-out caller is a 401,
 * a malformed id is the same 404 as a row that is not there, and a bad body or
 * key is a 400. Everything else is the function's SQLSTATEs, mapped the way the
 * other money routes map them.
 */

type RouteContext = { params: Promise<{ id: string }> };

const ROUTE = "POST /api/transactions/[id]/reverse";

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
    logRoute(ROUTE, 404, startedAt, "malformed transaction id");
    return NextResponse.json(apiError("not_found", REVERSAL_MESSAGES.notFound), {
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

  const reversal = checkReverseBody(raw);

  if (!reversal.allowed) {
    logRoute(ROUTE, 400, startedAt, "body");
    return NextResponse.json(apiError(reversal.code, reversal.message), {
      status: 400,
    });
  }

  const supabase = await createClient();

  // One call, one transaction: the original is locked and its game re-read
  // inside the function (§9 rules 6, 7 and 11).
  const { data, error } = await supabase.rpc("reverse_transaction", {
    p_transaction_id: id,
    p_idempotency_key: reversal.body.idempotencyKey,
  });

  if (error) {
    const refusal = rpcRefusal(error, {
      notFound: REVERSAL_MESSAGES.notFound,
      notActive: REVERSAL_MESSAGES.gameNotActive,
      refused: REVERSAL_MESSAGES.refused,
    });

    logRoute(
      ROUTE,
      refusal.status,
      startedAt,
      `transaction=${id} pg=${error.code ?? "unknown"}`,
    );

    return NextResponse.json(apiError(refusal.code, refusal.message), {
      status: refusal.status,
    });
  }

  const written = readReverseResult(data, id);

  if (!written) {
    logRoute(ROUTE, 500, startedAt, "rpc shape");
    return NextResponse.json(unexpectedFailure(), { status: 500 });
  }

  // The rows carry the game the function resolved; the balances are the view's,
  // read here rather than taken from the function's copy (§9 rule 5).
  const gameId = written[0].game_id;

  const { data: balances, error: balanceError } = await supabase
    .from("player_balances")
    .select("*")
    .eq("game_id", gameId)
    .overrideTypes<PlayerBalanceRow[], { merge: false }>();

  if (balanceError) {
    // The write landed; this is the read-back failing, and a retry is safe
    // because the key makes it one reversal.
    logRoute(ROUTE, 500, startedAt, `pg=${balanceError.code}`);
    return NextResponse.json(unexpectedFailure(), { status: 500 });
  }

  const result: TransactionResult = { transactions: written, balances: balances ?? [] };

  // **Always 200.** The function knows whether this key has been seen: a repeat
  // returns the batch it wrote the first time and writes nothing. The route
  // cannot tell the two apart without deriving the batch id itself, and a second
  // derivation in TypeScript is the mistake this route does not make.
  logRoute(ROUTE, 200, startedAt, `transaction=${id} rows=${written.length}`);

  return NextResponse.json({ data: result } satisfies ApiResponse<TransactionResult>);
}
