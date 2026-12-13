import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";

import {
  GAME_MESSAGES,
  apiError,
  boardSetFromPath,
  logRoute,
  unexpectedFailure,
} from "@/lib/games";
import { createClient } from "@/lib/supabase/server";
import type { ApiResponse, BoardSpaceRow } from "@/lib/types";

/**
 * §8 `GET /api/boards/[set]`: the 40 spaces of one set, for any signed-in user.
 *
 * The board is the same in every game (§6.7), so this route has no game to scope
 * to — but it still checks the session (§9 rule 17), and `anon` holds no
 * privilege on `board_spaces` (§7: readable by everyone signed in, written by
 * nobody).
 */

type RouteContext = { params: Promise<{ set: string }> };

export async function GET(_request: Request, context: RouteContext) {
  const startedAt = Date.now();
  const { set } = await context.params;
  const { userId } = await auth();

  if (!userId) {
    logRoute("GET /api/boards/[set]", 401, startedAt);
    return NextResponse.json(apiError("no_session", GAME_MESSAGES.noSession), {
      status: 401,
    });
  }

  const boardSet = boardSetFromPath(set);

  if (boardSet === null) {
    logRoute("GET /api/boards/[set]", 404, startedAt, `set=${set.slice(0, 8)}`);
    return NextResponse.json(apiError("not_found", GAME_MESSAGES.boardNotFound), {
      status: 404,
    });
  }

  const supabase = await createClient();

  const { data, error } = await supabase
    .from("board_spaces")
    .select("*")
    .eq("board_set", boardSet)
    .order("space_index", { ascending: true })
    .overrideTypes<BoardSpaceRow[], { merge: false }>();

  if (error) {
    logRoute("GET /api/boards/[set]", 500, startedAt, `pg=${error.code}`);
    return NextResponse.json(unexpectedFailure(), { status: 500 });
  }

  const spaces = data ?? [];
  logRoute("GET /api/boards/[set]", 200, startedAt, `set=${boardSet} spaces=${spaces.length}`);

  return NextResponse.json({ data: spaces } satisfies ApiResponse<BoardSpaceRow[]>);
}
