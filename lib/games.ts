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

/** §7: a player's name is 1–24 characters, unique inside its game. */
export const PLAYER_NAME_MIN_LENGTH = 1;
export const PLAYER_NAME_MAX_LENGTH = 24;

/**
 * §7 says a token is "one of the eight classic tokens" and never lists them, so
 * this is a shape check and not a value check: something short enough to be a
 * token. The list belongs in the contract, and the other lane is writing it
 * there; inventing one here would put a second, silent source of truth in the
 * database's path.
 */
export const PLAYER_TOKEN_MAX_LENGTH = 32;

/** §7: seat order around the table, 0–7. */
export const SORT_ORDER_MIN = 0;
export const SORT_ORDER_MAX = 7;

/** §9 rule 9's ceiling: 1,000,000.00, in minor units. */
export const MONEY_MAX = 100000000;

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
  playerNotFound: "That player is not at this table.",
  playerNameInvalid: `A player's name needs between ${PLAYER_NAME_MIN_LENGTH} and ${PLAYER_NAME_MAX_LENGTH} characters.`,
  playerNameTaken: "Somebody at this table is already called that.",
  tokenInvalid: "That is not a token this table can use.",
  tokenTaken: "Another player already has that token.",
  // No hex literal in this sentence: the design system's own test forbids one
  // outside globals.css, and it is right to — a colour belongs to a token, and a
  // message is not the place to introduce another.
  colourInvalid: "A player's colour has to be a hex value.",
  sortOrderInvalid: `Seats are numbered ${SORT_ORDER_MIN} to ${SORT_ORDER_MAX}.`,
  startingBalanceInvalid:
    "A starting balance is a whole number of pence or cents, up to 1,000,000.00.",
  gameNotSetup: "Players can only be added before the game starts.",
  playerRemovalOnlyInSetup: "Players can only be removed before the game starts.",
  tableFull: "the board has eight tokens.",
  startingBalanceOnlyInSetup:
    "The starting balance can only be changed before the game starts.",
  playerHasHistory:
    "That player has a ledger, so they cannot be removed. The ledger is the record.",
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

/** §7: a player's name, or null if it cannot be one. Trimmed before measuring. */
export function normalisePlayerName(raw: unknown): string | null {
  if (typeof raw !== "string") {
    return null;
  }

  const name = raw.trim();

  if (name.length < PLAYER_NAME_MIN_LENGTH || name.length > PLAYER_NAME_MAX_LENGTH) {
    return null;
  }

  return name;
}

/**
 * A token's **shape**, not its value. §7 says "one of the eight classic tokens"
 * and the contract does not list them, so nothing here pretends to know which
 * eight: a token is a short non-empty string, its uniqueness inside the game is
 * the database's job, and which eight are offered is the screen's.
 */
export function isValidToken(raw: unknown): raw is string {
  return (
    typeof raw === "string" &&
    raw.trim().length > 0 &&
    raw.length <= PLAYER_TOKEN_MAX_LENGTH
  );
}

/** §7: a hex colour. The palette for players is not enumerated in the contract. */
export function isValidColour(raw: unknown): raw is string {
  return typeof raw === "string" && /^#[0-9A-Fa-f]{6}$/.test(raw);
}

/** §7: seat order around the table, 0–7. */
export function isValidSortOrder(raw: unknown): raw is number {
  return (
    typeof raw === "number" &&
    Number.isInteger(raw) &&
    raw >= SORT_ORDER_MIN &&
    raw <= SORT_ORDER_MAX
  );
}

/**
 * A starting balance: whole minor units, from nothing up to §9 rule 9's ceiling.
 *
 * **Zero is allowed, and that is a judgement call** — flagged in the PR. §9 rule
 * 9's "positive" is written about an amount keyed at the unit for a transaction,
 * where a slip of the keypad becomes a debt; a starting balance of nothing is a
 * player who begins broke, which a table can mean. It is one comparison if the
 * product owner would rather it were refused.
 */
export function isValidStartingBalance(raw: unknown): raw is number {
  return (
    typeof raw === "number" &&
    Number.isInteger(raw) &&
    raw >= 0 &&
    raw <= MONEY_MAX
  );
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
