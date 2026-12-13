import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";

import { GAME_MESSAGES, apiError, isRecord, isUuid, logRoute, unexpectedFailure } from "@/lib/games";
import {
  IDEMPOTENCY_KEY_MAX_LENGTH,
  LEDGER_MESSAGES,
  MEMO_MAX_LENGTH,
  checkAmount,
  checkGameStatus,
  checkMovement,
  isMovementKind,
  movementRow,
  readTransactionResult,
} from "@/lib/ledger";
import { createClient } from "@/lib/supabase/server";
import type {
  ApiResponse,
  GameRow,
  PlayerBalanceRow,
  PlayerRow,
  TransactionResult,
  TransactionRow,
} from "@/lib/types";

/**
 * §8 `POST /api/games/[id]/transactions` — the single movement.
 *
 * `pay_in`, `pay_bank` and `pay_player` (§2 steps 7–9), one row each. **A
 * two-sided payment goes through the RPC the schema already has**, which takes
 * the game's row lock, re-reads the game's status and the caller's `sub` inside
 * its own transaction, refuses a bankrupt end, and is idempotent on the key it is
 * given. The two one-sided kinds have no such function — their insert is gated by
 * RLS, which re-reads the game's status at insert time, and by the unique key.
 *
 * Nothing here re-implements the RPC's guards in TypeScript. The checks in
 * `lib/ledger.ts` are there so a refusal can be written for the person at the
 * table and so the screen can apply the same rules; the database remains the
 * authority.
 */

type RouteContext = { params: Promise<{ id: string }> };

type HostedGame = Pick<GameRow, "id" | "status">;

export async function POST(request: Request, context: RouteContext) {
  const startedAt = Date.now();
  const { id } = await context.params;
  const { userId } = await auth();

  if (!userId) {
    logRoute("POST /api/games/[id]/transactions", 401, startedAt);
    return NextResponse.json(apiError("no_session", GAME_MESSAGES.noSession), {
      status: 401,
    });
  }

  if (!isUuid(id)) {
    logRoute("POST /api/games/[id]/transactions", 404, startedAt, "malformed game id");
    return NextResponse.json(apiError("not_found", LEDGER_MESSAGES.gameNotFound), {
      status: 404,
    });
  }

  let body: unknown;

  try {
    body = await request.json();
  } catch {
    logRoute("POST /api/games/[id]/transactions", 400, startedAt, "unparseable");
    return NextResponse.json(apiError("validation", GAME_MESSAGES.badRequest), {
      status: 400,
    });
  }

  if (!isRecord(body)) {
    logRoute("POST /api/games/[id]/transactions", 400, startedAt, "not an object");
    return NextResponse.json(apiError("validation", GAME_MESSAGES.badRequest), {
      status: 400,
    });
  }

  if (!isMovementKind(body.kind)) {
    logRoute("POST /api/games/[id]/transactions", 400, startedAt, "kind");
    return NextResponse.json(apiError("validation", LEDGER_MESSAGES.kindInvalid), {
      status: 400,
    });
  }

  // §9 rules 8 and 9: the amount is checked before anything is read. Whole minor
  // units, positive, at most 1,000,000.00 — and never against a balance, because
  // §2 step 15 says a payment may take a player below zero.
  const amountCheck = checkAmount(body.amount);

  if (!amountCheck.allowed) {
    logRoute("POST /api/games/[id]/transactions", 400, startedAt, "amount");
    return NextResponse.json(apiError(amountCheck.code, amountCheck.message), {
      status: 400,
    });
  }

  const amount = amountCheck.amount;

  const idempotencyKey = body.idempotencyKey;

  if (
    typeof idempotencyKey !== "string" ||
    idempotencyKey.trim().length === 0 ||
    idempotencyKey.length > IDEMPOTENCY_KEY_MAX_LENGTH
  ) {
    logRoute("POST /api/games/[id]/transactions", 400, startedAt, "idempotency key");
    return NextResponse.json(apiError("validation", LEDGER_MESSAGES.keyRequired), {
      status: 400,
    });
  }

  let memo: string | null = null;

  if (body.memo !== undefined && body.memo !== null) {
    if (typeof body.memo !== "string" || body.memo.length > MEMO_MAX_LENGTH) {
      logRoute("POST /api/games/[id]/transactions", 400, startedAt, "memo");
      return NextResponse.json(apiError("validation", LEDGER_MESSAGES.memoTooLong), {
        status: 400,
      });
    }

    // A note of spaces is no note (§7's cap counts characters, not meaning).
    memo = body.memo.trim() === "" ? null : body.memo;
  }

  const ends = {
    fromPlayerId: typeof body.fromPlayerId === "string" ? body.fromPlayerId : null,
    toPlayerId: typeof body.toPlayerId === "string" ? body.toPlayerId : null,
  };

  const supabase = await createClient();

  const { data: games, error: gameError } = await supabase
    .from("games")
    .select("id, status")
    .eq("id", id)
    .eq("host_id", userId)
    .limit(1)
    .overrideTypes<HostedGame[], { merge: false }>();

  if (gameError) {
    logRoute("POST /api/games/[id]/transactions", 500, startedAt, `pg=${gameError.code}`);
    return NextResponse.json(unexpectedFailure(), { status: 500 });
  }

  const game = games?.[0] ?? null;

  if (!game) {
    logRoute("POST /api/games/[id]/transactions", 404, startedAt, `game=${id}`);
    return NextResponse.json(apiError("not_found", LEDGER_MESSAGES.gameNotFound), {
      status: 404,
    });
  }

  // The game's own precondition first, before any seat is looked up: a game that
  // has not started refuses every movement, whoever the body names.
  const statusCheck = checkGameStatus(game.status);

  if (!statusCheck.allowed) {
    logRoute("POST /api/games/[id]/transactions", 409, startedAt, `game=${id} ${game.status}`);
    return NextResponse.json(apiError(statusCheck.code, statusCheck.message), {
      status: 409,
    });
  }

  // The double tap (§9 rule 7): the key is unique per game, so a repeat finds the
  // first write and is answered with it rather than moving money again.
  const repeated = await findByIdempotencyKey(supabase, id, idempotencyKey);

  if (repeated.error) {
    logRoute("POST /api/games/[id]/transactions", 500, startedAt, `pg=${repeated.error}`);
    return NextResponse.json(unexpectedFailure(), { status: 500 });
  }

  if (repeated.rows.length > 0) {
    logRoute("POST /api/games/[id]/transactions", 200, startedAt, `game=${id} repeat`);
    return answered(200, repeated.rows, id, supabase, startedAt);
  }

  // Only the players this movement names are read, and only from this game.
  const involved = [ends.fromPlayerId, ends.toPlayerId].filter(
    (value): value is string => typeof value === "string" && isUuid(value),
  );

  let atTable: PlayerRow[] = [];

  if (involved.length > 0) {
    const { data: players, error: playerError } = await supabase
      .from("players")
      .select("*")
      .eq("game_id", id)
      .in("id", involved)
      .overrideTypes<PlayerRow[], { merge: false }>();

    if (playerError) {
      logRoute("POST /api/games/[id]/transactions", 500, startedAt, `pg=${playerError.code}`);
      return NextResponse.json(unexpectedFailure(), { status: 500 });
    }

    atTable = players ?? [];
  }

  for (const [given, label] of [
    [ends.fromPlayerId, "payer"],
    [ends.toPlayerId, "payee"],
  ] as const) {
    if (given && !atTable.some((player) => player.id === given)) {
      logRoute("POST /api/games/[id]/transactions", 422, startedAt, `game=${id} ${label}`);
      return NextResponse.json(
        apiError("rule_refused", LEDGER_MESSAGES.playerNotAtTable),
        { status: 422 },
      );
    }
  }

  const movement = checkMovement({
    kind: body.kind,
    gameStatus: game.status,
    ends,
    players: atTable,
  });

  if (!movement.allowed) {
    const status = movement.code === "conflict" ? 409 : 422;

    logRoute("POST /api/games/[id]/transactions", status, startedAt, `game=${id} refused`);
    return NextResponse.json(apiError(movement.code, movement.message), { status });
  }

  // The two-sided payment has a function, and going through it is not optional:
  // it takes the game's row lock and is the only path that writes both ends
  // atomically (§9 rule 11).
  if (body.kind === "pay_player") {
    const { data, error } = await supabase.rpc("pay_player", {
      p_game_id: id,
      p_from_player_id: ends.fromPlayerId,
      p_to_player_id: ends.toPlayerId,
      p_amount: amount,
      p_memo: memo,
      p_idempotency_key: idempotencyKey,
    });

    if (error) {
      return refuseRpc(error, startedAt, id);
    }

    const written = readTransactionResult(data);

    if (!written || written.length === 0) {
      logRoute("POST /api/games/[id]/transactions", 500, startedAt, "rpc shape");
      return NextResponse.json(unexpectedFailure(), { status: 500 });
    }

    logRoute("POST /api/games/[id]/transactions", 201, startedAt, `game=${id}`);

    return answered(201, written, id, supabase, startedAt);
  }

  const { data: inserted, error: insertError } = await supabase
    .from("transactions")
    .insert(
      movementRow({
        kind: body.kind,
        gameId: id,
        ends,
        amount,
        memo,
        idempotencyKey,
        createdBy: userId,
      }),
    )
    .select("*")
    .overrideTypes<TransactionRow[], { merge: false }>();

  if (insertError) {
    // A key that arrived between the check and the insert is the same double tap
    // seen twice: the first write wins and this one is answered with it.
    if (insertError.code === "23505") {
      const again = await findByIdempotencyKey(supabase, id, idempotencyKey);

      if (again.rows.length > 0) {
        logRoute("POST /api/games/[id]/transactions", 200, startedAt, `game=${id} race`);
        return answered(200, again.rows, id, supabase, startedAt);
      }
    }

    if (insertError.code === "23514") {
      logRoute("POST /api/games/[id]/transactions", 400, startedAt, `game=${id} check`);
      return NextResponse.json(apiError("validation", LEDGER_MESSAGES.amountInvalid), {
        status: 400,
      });
    }

    logRoute("POST /api/games/[id]/transactions", 500, startedAt, `pg=${insertError.code}`);
    return NextResponse.json(unexpectedFailure(), { status: 500 });
  }

  const row = inserted?.[0] ?? null;

  if (!row) {
    logRoute("POST /api/games/[id]/transactions", 500, startedAt, "no row");
    return NextResponse.json(unexpectedFailure(), { status: 500 });
  }

  logRoute("POST /api/games/[id]/transactions", 201, startedAt, `game=${id}`);

  return answered(201, [row], id, supabase, startedAt);
}

/** The rows already written under this key, if any (§9 rule 7). */
async function findByIdempotencyKey(
  supabase: Awaited<ReturnType<typeof createClient>>,
  gameId: string,
  key: string,
): Promise<{ rows: TransactionRow[]; error?: string }> {
  const { data, error } = await supabase
    .from("transactions")
    .select("*")
    .eq("game_id", gameId)
    .eq("idempotency_key", key)
    .overrideTypes<TransactionRow[], { merge: false }>();

  if (error) {
    return { rows: [], error: error.code };
  }

  return { rows: data ?? [] };
}

/**
 * The answer: the rows this write is responsible for, and the balances **from the
 * view** (§8, §9 rule 5). The balances are read here rather than taken from the
 * RPC so that one route and the other answer from the same place.
 */
async function answered(
  status: number,
  transactions: TransactionRow[],
  gameId: string,
  supabase: Awaited<ReturnType<typeof createClient>>,
  startedAt: number,
): Promise<NextResponse> {
  const { data: balances, error } = await supabase
    .from("player_balances")
    .select("*")
    .eq("game_id", gameId)
    .overrideTypes<PlayerBalanceRow[], { merge: false }>();

  if (error) {
    // The write landed; this is the read-back failing, and a retry is safe
    // because the key makes it idempotent.
    logRoute("POST /api/games/[id]/transactions", 500, startedAt, `pg=${error.code}`);
    return NextResponse.json(unexpectedFailure(), { status: 500 });
  }

  const result: TransactionResult = { transactions, balances: balances ?? [] };

  return NextResponse.json({ data: result } satisfies ApiResponse<TransactionResult>, {
    status,
  });
}

/**
 * The RPC's own refusals, as §8's codes. Its SQLSTATEs are the contract the
 * migration wrote down: 22023 a bad argument, 42501 not the caller's game,
 * P0002 no such game, 55000 the game is not active, P0001 a rule refused —
 * including §9 rule 13's bankrupt player — and 23505 a key already used.
 */
function refuseRpc(
  error: { code?: string; message?: string },
  startedAt: number,
  gameId: string,
): NextResponse {
  const detail = `pg=${error.code ?? "unknown"}`;
  const message = error.message ?? LEDGER_MESSAGES.movementNotAllowed;

  if (error.code === "22023") {
    logRoute("POST /api/games/[id]/transactions", 400, startedAt, `game=${gameId} ${detail}`);
    return NextResponse.json(apiError("validation", message), { status: 400 });
  }

  if (error.code === "42501" || error.code === "P0002") {
    logRoute("POST /api/games/[id]/transactions", 404, startedAt, `game=${gameId} ${detail}`);
    return NextResponse.json(apiError("not_found", LEDGER_MESSAGES.gameNotFound), {
      status: 404,
    });
  }

  if (error.code === "55000") {
    logRoute("POST /api/games/[id]/transactions", 409, startedAt, `game=${gameId} ${detail}`);
    return NextResponse.json(apiError("conflict", LEDGER_MESSAGES.gameNotStarted), {
      status: 409,
    });
  }

  if (error.code === "P0001" || error.code === "23505") {
    const status = error.code === "23505" ? 409 : 422;

    logRoute("POST /api/games/[id]/transactions", status, startedAt, `game=${gameId} ${detail}`);
    return NextResponse.json(
      apiError(status === 409 ? "conflict" : "rule_refused", message),
      { status },
    );
  }

  logRoute("POST /api/games/[id]/transactions", 500, startedAt, `game=${gameId} ${detail}`);
  return NextResponse.json(unexpectedFailure(), { status: 500 });
}
