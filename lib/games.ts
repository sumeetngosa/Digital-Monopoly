/**
 * The rules for a game (§6.2, §7, §8), in one place.
 *
 * Pure by design: the screen applies the same rules the routes do — a name is
 * checked before a button enables, a status decides which controls the table
 * offers, a space is ownable or it is not — so nothing here may import a server
 * SDK, `next/server` or the Supabase client, or importing it from a client
 * component would break the bundle. The server-side helpers live in
 * `lib/supabase`.
 */

import {
  BOARD_SETS,
  GAME_STATUSES,
  type ApiError,
  type ApiErrorCode,
  type BoardSet,
  type GameStatus,
  type SpaceKind,
} from "@/lib/types";

/** §7: a game's name is 1–60 characters. */
export const GAME_NAME_MIN_LENGTH = 1;
export const GAME_NAME_MAX_LENGTH = 60;

/** §8: `GET /api/games/[id]` returns the last 50 ledger rows. */
export const RECENT_TRANSACTION_LIMIT = 50;

/**
 * The words the person at the table reads (§8: "written for the person at the
 * table"). One definition, so a screen can show the same sentence the route
 * would have refused with.
 */
export const GAME_MESSAGES = {
  noSession: "Sign in to use the banking unit.",
  notYourGame: "That game belongs to another banker.",
  gameNotFound: "That game is not here.",
  boardNotFound: "That board set does not exist.",
  badRequest: "That request was not something the unit can read.",
  nothingToChange: "That request did not ask for anything to change.",
  statusInvalid: "A game is setup, active or ended — nothing else.",
  winnerInvalid: "That is not a player's id.",
  serverError: "The unit could not reach its ledger just now. Try again in a moment.",
  nameInvalid: `A game's name needs between ${GAME_NAME_MIN_LENGTH} and ${GAME_NAME_MAX_LENGTH} characters.`,
  boardSetInvalid: "Pick the US or the UK board.",
  invalidTransition: "A game goes from setup to started to ended, in that order.",
  alreadyActive: "This game has already started.",
  notStarted: "This game has not started yet — delete it instead of ending it.",
  gameEnded: "This game has ended, so nothing on it can change.",
  winnerNotAtTable: "That player is not at this table.",
  winnerNeedsEnded: "A winner can only be named when the game ends.",
  deleteWithHistory:
    "This game has a ledger, so it cannot be deleted. The ledger is the record.",
  statusUnchanged: "That is already this game's status.",
} as const;

/**
 * CLAUDE.md: every route returns `{ data }` or `{ error: { code, message } }`.
 * This builds the second one, so the shape exists in a single place.
 */
export function apiError(code: ApiErrorCode, message: string): ApiError {
  return { error: { code, message } };
}

/**
 * The body for a failure that is not the caller's fault: the database refused or
 * did not reply (§8's 500). Its own helper so no handler is tempted to reach for
 * `rule_refused`, which would tell the person at the table that they did
 * something wrong when the server did.
 */
export function unexpectedFailure(): ApiError {
  return apiError("server_error", GAME_MESSAGES.serverError);
}

/**
 * A game's name, or null if it cannot be one. Trimmed first: a name of spaces is
 * an empty name, and the length the database checks (§7) is the length of what
 * is stored.
 */
export function normaliseGameName(raw: unknown): string | null {
  if (typeof raw !== "string") {
    return null;
  }

  const name = raw.trim();

  if (name.length < GAME_NAME_MIN_LENGTH || name.length > GAME_NAME_MAX_LENGTH) {
    return null;
  }

  return name;
}

/** §7: the board is `us` or `uk`, and it cannot change once the game exists. */
export function isBoardSet(value: unknown): value is BoardSet {
  return typeof value === "string" && (BOARD_SETS as readonly string[]).includes(value);
}

/** §7: `games.status` is one of three values. */
export function isGameStatus(value: unknown): value is GameStatus {
  return (
    typeof value === "string" && (GAME_STATUSES as readonly string[]).includes(value)
  );
}

/**
 * A uuid, checked before it reaches the database. PostgREST answers a malformed
 * uuid with a 400 of its own, which would reach the caller as "the unit broke"
 * instead of "that game is not here"; checking here keeps a bad id a 404.
 */
export function isUuid(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
  );
}

/** §8's `GET /api/boards/[set]`: the path only carries the two sets. */
export function boardSetFromPath(value: string | undefined): BoardSet | null {
  return isBoardSet(value) ? value : null;
}

export type StatusChange =
  | { allowed: true }
  | { allowed: false; code: ApiErrorCode; message: string };

/**
 * Which status changes are legal (§6.2, §6.9, §9 rule 21).
 *
 * `setup` → `active` is starting the game; `active` → `ended` is ending it with
 * a winner. An ended game is read-only, so nothing leaves it, and a game cannot
 * go back to `setup`. Starting one that is already active is refused, because
 * the player list locks when it starts (§6.2).
 *
 * Ending a game that never started is refused too: §6.2 gives deletion for a
 * game that is still empty, and an ended game is a frozen one. **Judgement
 * call** — flagged in the PR; it is this one branch if the product owner wants
 * a setup game endable.
 */
export function checkStatusChange(from: GameStatus, to: GameStatus): StatusChange {
  // An ended game is answered as ended even when the request repeats "ended":
  // §9 rule 21 is about why the write is refused, and "already this status"
  // would hide the real reason from the person at the table.
  if (from === "ended") {
    return { allowed: false, code: "conflict", message: GAME_MESSAGES.gameEnded };
  }

  if (from === to) {
    return { allowed: false, code: "conflict", message: GAME_MESSAGES.statusUnchanged };
  }

  if (from === "setup" && to === "active") {
    return { allowed: true };
  }

  if (from === "active" && to === "ended") {
    return { allowed: true };
  }

  if (from === "setup" && to === "ended") {
    return { allowed: false, code: "conflict", message: GAME_MESSAGES.notStarted };
  }

  if (to === "active") {
    return { allowed: false, code: "conflict", message: GAME_MESSAGES.alreadyActive };
  }

  return { allowed: false, code: "conflict", message: GAME_MESSAGES.invalidTransition };
}

/**
 * §7: a space can be owned if it is a street, a railroad or a utility. These are
 * the spaces that get a holding row when a game starts (§2 step 5), and the ones
 * the ledger shows a price for.
 */
export const OWNABLE_KINDS: readonly SpaceKind[] = ["street", "railroad", "utility"];

export function isOwnableSpace(kind: SpaceKind): boolean {
  return OWNABLE_KINDS.includes(kind);
}

/** A parsed JSON body, narrowed without a cast: routes read untrusted input. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * CLAUDE.md: log ids, codes and timings, and never a whole request body, a
 * balance or a name. This is the only logging the games routes do, so the rule
 * lives in one place rather than in the habits of four handlers.
 *
 * `detail` is for an id — a game's, never a player's name — and the status is
 * the code: below 400 it is one line of context, at or above it is an error.
 */
export function logRoute(
  route: string,
  status: number,
  startedAt: number,
  detail?: string,
): void {
  const parts = [`[${route}]`, String(status), `${Date.now() - startedAt}ms`];

  if (detail) {
    parts.push(detail);
  }

  const line = parts.join(" ");

  if (status >= 400) {
    console.error(line);
  } else {
    console.info(line);
  }
}

/** True when the game is one the banker may still write to (§9 rule 21). */
export function isWritable(status: GameStatus): boolean {
  return status === "setup" || status === "active";
}

/** True once the game is frozen: every write is refused with a clear message. */
export function isFrozen(status: GameStatus): boolean {
  return status === "ended";
}
