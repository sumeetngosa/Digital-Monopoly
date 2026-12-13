import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";

import {
  GAME_MESSAGES,
  apiError,
  isBoardSet,
  isRecord,
  logRoute,
  normaliseGameName,
  unexpectedFailure,
} from "@/lib/games";
import { createClient } from "@/lib/supabase/server";
import type { ApiResponse, GameListItem, GameRow } from "@/lib/types";

/**
 * §8 `GET /api/games` and `POST /api/games`.
 *
 * Both check the Clerk session before touching the database (§9 rule 17) and
 * scope every query to the caller (§9 rule 1). The Supabase call carries the
 * banker's own token, so RLS is the gate that does not depend on this file being
 * right.
 */

/** What the list query brings back: the game, plus the count of its players. */
type GameListRow = GameRow & { players: { count: number }[] };

/**
 * One shape for the list. Written out rather than spread, so the embedded
 * `players` the count comes from cannot leak into the response and the screen
 * gets exactly the fields `GameListItem` promises (§6.2's name, board set, player
 * count and status, plus its timestamps).
 */
function toListItem(row: GameListRow): GameListItem {
  return {
    id: row.id,
    host_id: row.host_id,
    name: row.name,
    board_set: row.board_set,
    currency_symbol: row.currency_symbol,
    starting_balance: row.starting_balance,
    status: row.status,
    winner_player_id: row.winner_player_id,
    created_at: row.created_at,
    updated_at: row.updated_at,
    ended_at: row.ended_at,
    player_count: row.players[0]?.count ?? 0,
  };
}

export async function GET() {
  const startedAt = Date.now();
  const { userId } = await auth();

  if (!userId) {
    logRoute("GET /api/games", 401, startedAt);
    return NextResponse.json(apiError("no_session", GAME_MESSAGES.noSession), {
      status: 401,
    });
  }

  const supabase = await createClient();

  // §6.2: ordered by last activity — `updated_at`, which a money write moves as
  // well as an edit to the game — and scoped to the caller. RLS refuses another
  // banker's rows as well; the filter is the second gate, never the only one.
  const { data, error } = await supabase
    .from("games")
    .select("*, players!players_game_id_fkey(count)")
    .eq("host_id", userId)
    .order("updated_at", { ascending: false })
    .overrideTypes<GameListRow[], { merge: false }>();

  if (error) {
    logRoute("GET /api/games", 500, startedAt, `pg=${error.code}`);
    return NextResponse.json(unexpectedFailure(), { status: 500 });
  }

  const games = (data ?? []).map(toListItem);
  logRoute("GET /api/games", 200, startedAt, `games=${games.length}`);

  return NextResponse.json({ data: games } satisfies ApiResponse<GameListItem[]>);
}

export async function POST(request: Request) {
  const startedAt = Date.now();
  const { userId } = await auth();

  if (!userId) {
    logRoute("POST /api/games", 401, startedAt);
    return NextResponse.json(apiError("no_session", GAME_MESSAGES.noSession), {
      status: 401,
    });
  }

  let body: unknown;

  try {
    body = await request.json();
  } catch {
    // The body is logged as nothing at all: never a request body (CLAUDE.md).
    logRoute("POST /api/games", 400, startedAt, "unparseable");
    return NextResponse.json(apiError("validation", GAME_MESSAGES.badRequest), {
      status: 400,
    });
  }

  if (!isRecord(body)) {
    logRoute("POST /api/games", 400, startedAt, "not an object");
    return NextResponse.json(apiError("validation", GAME_MESSAGES.badRequest), {
      status: 400,
    });
  }

  const name = normaliseGameName(body.name);

  if (name === null) {
    logRoute("POST /api/games", 400, startedAt, "name");
    return NextResponse.json(apiError("validation", GAME_MESSAGES.nameInvalid), {
      status: 400,
    });
  }

  if (!isBoardSet(body.boardSet)) {
    logRoute("POST /api/games", 400, startedAt, "board set");
    return NextResponse.json(apiError("validation", GAME_MESSAGES.boardSetInvalid), {
      status: 400,
    });
  }

  const supabase = await createClient();

  // `host_id` comes from the session and never from the body: the client cannot
  // choose the banker (§7). `currency_symbol` is derived from the board set by a
  // trigger, and the status and starting balance take their defaults (§7).
  // Read back as a one-row array rather than `.single()`: the client carries no
  // generated types, and the library's own type check rejects a concrete row type
  // on an untyped result. One row in an array is the same guarantee — and it needs
  // no cast, which is what a mismatch must never be papered over with.
  const { data: inserted, error } = await supabase
    .from("games")
    .insert({ host_id: userId, name, board_set: body.boardSet })
    .select("*")
    .overrideTypes<GameRow[], { merge: false }>();

  const game = inserted?.[0] ?? null;

  // `!game` as well as `error`: the row is read back through RLS, so a write that
  // somehow returns nothing is a failure to answer with, not a game to return.
  if (error || !game) {
    logRoute("POST /api/games", 500, startedAt, `pg=${error?.code ?? "no row"}`);
    return NextResponse.json(unexpectedFailure(), { status: 500 });
  }

  logRoute("POST /api/games", 201, startedAt, `game=${game.id}`);

  return NextResponse.json({ data: game } satisfies ApiResponse<GameRow>, {
    status: 201,
  });
}
