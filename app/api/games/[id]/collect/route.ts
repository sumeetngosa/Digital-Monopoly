import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";

import { GAME_MESSAGES, apiError, isRecord, isUuid, logRoute, unexpectedFailure } from "@/lib/games";
import {
  IDEMPOTENCY_KEY_MAX_LENGTH,
  LEDGER_MESSAGES,
  MEMO_MAX_LENGTH,
  checkAmount,
  checkCollect,
  checkGameStatus,
  readTransactionResult,
  rpcRefusal,
  type CollectPayer,
} from "@/lib/ledger";
import { createClient } from "@/lib/supabase/server";
import type {
  ApiResponse,
  GameRow,
  PlayerBalanceRow,
  PlayerRow,
  TransactionResult,
} from "@/lib/types";

/**
 * §8 `POST /api/games/[id]/collect` — one collector, several payers, one batch.
 *
 * **The whole batch is one Postgres transaction** (§9 rule 11), and it is the
 * function's: `public.collect_from_players` takes the game's row lock, re-reads
 * the game's status and the caller's `sub` inside its own transaction, checks
 * every payer, and writes one row per payer sharing a batch id. A collect is the
 * flow where a partial write would hurt most — a collector credited for three of
 * five payers is a game that has to be unwound by hand — so nothing here writes
 * a row itself.
 *
 * **The idempotency keys are the function's too.** §7 makes a key unique per
 * game, and a batch is N rows from one client key, so the function derives each
 * row's key as `key || ':' || payer_id` and the batch id as
 * `md5(game_id || '|' || key)`. The route sends the client's single key and
 * derives nothing: a second scheme here would collide with that one.
 *
 * A collect of one payer is legal and is not special-cased: it is a payment with
 * a batch id (§2 step 10).
 */

type RouteContext = { params: Promise<{ id: string }> };

type HostedGame = Pick<GameRow, "id" | "status">;

export async function POST(request: Request, context: RouteContext) {
  const startedAt = Date.now();
  const { id } = await context.params;
  const { userId } = await auth();

  if (!userId) {
    logRoute("POST /api/games/[id]/collect", 401, startedAt);
    return NextResponse.json(apiError("no_session", GAME_MESSAGES.noSession), {
      status: 401,
    });
  }

  if (!isUuid(id)) {
    logRoute("POST /api/games/[id]/collect", 404, startedAt, "malformed game id");
    return NextResponse.json(apiError("not_found", LEDGER_MESSAGES.gameNotFound), {
      status: 404,
    });
  }

  let body: unknown;

  try {
    body = await request.json();
  } catch {
    logRoute("POST /api/games/[id]/collect", 400, startedAt, "unparseable");
    return NextResponse.json(apiError("validation", GAME_MESSAGES.badRequest), {
      status: 400,
    });
  }

  if (!isRecord(body)) {
    logRoute("POST /api/games/[id]/collect", 400, startedAt, "not an object");
    return NextResponse.json(apiError("validation", GAME_MESSAGES.badRequest), {
      status: 400,
    });
  }

  const collectorPlayerId = body.collectorPlayerId;

  if (!isUuid(collectorPlayerId)) {
    logRoute("POST /api/games/[id]/collect", 400, startedAt, "collector");
    return NextResponse.json(apiError("validation", LEDGER_MESSAGES.playerNotAtTable), {
      status: 400,
    });
  }

  // **Every payer is validated before anything is written.** One bad amount
  // refuses the whole batch rather than writing the good ones — the same rule the
  // function applies, asked here so the refusal is a 400 with a sentence.
  if (!Array.isArray(body.payers) || body.payers.length === 0) {
    logRoute("POST /api/games/[id]/collect", 400, startedAt, "payers");
    return NextResponse.json(apiError("validation", LEDGER_MESSAGES.payersRequired), {
      status: 400,
    });
  }

  const payers: CollectPayer[] = [];

  for (const entry of body.payers) {
    if (!isRecord(entry) || !isUuid(entry.playerId)) {
      logRoute("POST /api/games/[id]/collect", 400, startedAt, "payer");
      return NextResponse.json(apiError("validation", LEDGER_MESSAGES.payerInvalid), {
        status: 400,
      });
    }

    const amount = checkAmount(entry.amount);

    if (!amount.allowed) {
      logRoute("POST /api/games/[id]/collect", 400, startedAt, "payer amount");
      return NextResponse.json(apiError(amount.code, amount.message), { status: 400 });
    }

    payers.push({ playerId: entry.playerId, amount: amount.amount });
  }

  const idempotencyKey = body.idempotencyKey;

  if (
    typeof idempotencyKey !== "string" ||
    idempotencyKey.trim().length === 0 ||
    idempotencyKey.length > IDEMPOTENCY_KEY_MAX_LENGTH
  ) {
    logRoute("POST /api/games/[id]/collect", 400, startedAt, "idempotency key");
    return NextResponse.json(apiError("validation", LEDGER_MESSAGES.keyRequired), {
      status: 400,
    });
  }

  let memo: string | null = null;

  if (body.memo !== undefined && body.memo !== null) {
    if (typeof body.memo !== "string" || body.memo.length > MEMO_MAX_LENGTH) {
      logRoute("POST /api/games/[id]/collect", 400, startedAt, "memo");
      return NextResponse.json(apiError("validation", LEDGER_MESSAGES.memoTooLong), {
        status: 400,
      });
    }

    memo = body.memo.trim() === "" ? null : body.memo;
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
    logRoute("POST /api/games/[id]/collect", 500, startedAt, `pg=${gameError.code}`);
    return NextResponse.json(unexpectedFailure(), { status: 500 });
  }

  const game = games?.[0] ?? null;

  if (!game) {
    logRoute("POST /api/games/[id]/collect", 404, startedAt, `game=${id}`);
    return NextResponse.json(apiError("not_found", LEDGER_MESSAGES.gameNotFound), {
      status: 404,
    });
  }

  const statusCheck = checkGameStatus(game.status);

  if (!statusCheck.allowed) {
    logRoute("POST /api/games/[id]/collect", 409, startedAt, `game=${id} ${game.status}`);
    return NextResponse.json(apiError(statusCheck.code, statusCheck.message), {
      status: 409,
    });
  }

  // The collector and every payer, from this game only.
  const involved = [collectorPlayerId, ...payers.map((payer) => payer.playerId)];

  const { data: players, error: playerError } = await supabase
    .from("players")
    .select("*")
    .eq("game_id", id)
    .in("id", involved)
    .overrideTypes<PlayerRow[], { merge: false }>();

  if (playerError) {
    logRoute("POST /api/games/[id]/collect", 500, startedAt, `pg=${playerError.code}`);
    return NextResponse.json(unexpectedFailure(), { status: 500 });
  }

  const atTable = players ?? [];

  const collect = checkCollect({
    gameStatus: game.status,
    collectorPlayerId,
    payers,
    players: atTable,
  });

  if (!collect.allowed) {
    logRoute("POST /api/games/[id]/collect", 422, startedAt, `game=${id} refused`);
    return NextResponse.json(apiError(collect.code, collect.message), { status: 422 });
  }

  // The one key the client sent. The function derives the rest.
  const { data, error } = await supabase.rpc("collect_from_players", {
    p_game_id: id,
    p_collector_player_id: collectorPlayerId,
    p_payers: payers,
    p_memo: memo,
    p_idempotency_key: idempotencyKey,
  });

  if (error) {
    const refusal = rpcRefusal(error, {
      notFound: LEDGER_MESSAGES.gameNotFound,
      notActive: LEDGER_MESSAGES.gameNotStarted,
      refused: LEDGER_MESSAGES.movementNotAllowed,
    });

    logRoute(
      "POST /api/games/[id]/collect",
      refusal.status,
      startedAt,
      `game=${id} pg=${error.code ?? "unknown"}`,
    );

    return NextResponse.json(apiError(refusal.code, refusal.message), {
      status: refusal.status,
    });
  }

  const written = readTransactionResult(data);

  if (!written || written.length === 0) {
    logRoute("POST /api/games/[id]/collect", 500, startedAt, "rpc shape");
    return NextResponse.json(unexpectedFailure(), { status: 500 });
  }

  const { data: balances, error: balanceError } = await supabase
    .from("player_balances")
    .select("*")
    .eq("game_id", id)
    .overrideTypes<PlayerBalanceRow[], { merge: false }>();

  if (balanceError) {
    logRoute("POST /api/games/[id]/collect", 500, startedAt, `pg=${balanceError.code}`);
    return NextResponse.json(unexpectedFailure(), { status: 500 });
  }

  const result: TransactionResult = { transactions: written, balances: balances ?? [] };

  // **Always 200, never 201.** The function is what knows whether this key has
  // been seen: on a repeat it returns the batch it wrote the first time and
  // writes nothing. The route cannot tell the two apart without deriving the
  // batch id itself, and a second derivation in TypeScript is exactly what this
  // task says not to write — so it does not claim to know which happened.
  logRoute("POST /api/games/[id]/collect", 200, startedAt, `game=${id} rows=${written.length}`);

  return NextResponse.json({ data: result } satisfies ApiResponse<TransactionResult>);
}
