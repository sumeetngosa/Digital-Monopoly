/**
 * The shared contract (§10): the row shapes of every table in §7, the five
 * enums, and the request and response bodies of §8.
 *
 * Defined once. Import these; never redeclare one, never keep a local copy, and
 * never widen one with a cast to dodge a mismatch — fix the contract instead.
 *
 * Two conventions, each mirroring the document it comes from:
 *
 * - **Rows are snake_case**, exactly as §7's tables are and exactly as
 *   `supabase-js` hands them back. A row type that renamed the columns would
 *   need a mapping layer between the query and the type, which is where drift
 *   starts.
 * - **Bodies are camelCase**, exactly as §8 writes them (`boardSet`,
 *   `fromPlayerId`, `idempotencyKey`). The route maps row to body in one place.
 *
 * Money is `MinorUnits`: a whole number of cents or pence, never a fraction
 * (§7, §9 rule 8). The database holds it as `bigint`, the cap is 1,000,000.00
 * (§9 rule 9), so a JS number is exact here — the largest amount the app can
 * store is far below `Number.MAX_SAFE_INTEGER`.
 */

/** A whole number of minor units: cents or pence. Never a fraction (§9 rule 8). */
export type MinorUnits = number;

/** An ISO 8601 timestamp, as Postgres and `JSON.stringify` write one. */
export type Timestamp = string;

// ---------------------------------------------------------------------------
// The five enums (§7)
//
// Each is an `as const` array so the type and the runtime list a route validates
// against are the same single definition.
// ---------------------------------------------------------------------------

/** §7: `us` | `uk`. Fixed once the game is created. */
export const BOARD_SETS = ["us", "uk"] as const;
export type BoardSet = (typeof BOARD_SETS)[number];

/** §7: `setup` | `active` | `ended`. */
export const GAME_STATUSES = ["setup", "active", "ended"] as const;
export type GameStatus = (typeof GAME_STATUSES)[number];

/** §7: `active` | `bankrupt`. */
export const PLAYER_STATUSES = ["active", "bankrupt"] as const;
export type PlayerStatus = (typeof PLAYER_STATUSES)[number];

/** §7: what a space on the board is. */
export const SPACE_KINDS = [
  "go",
  "street",
  "railroad",
  "utility",
  "tax",
  "card",
  "jail",
  "free_parking",
  "go_to_jail",
] as const;
export type SpaceKind = (typeof SPACE_KINDS)[number];

/** §7: the kind of a ledger row. The direction of money is in its two ends. */
export const TXN_KINDS = [
  "pay_in",
  "pay_bank",
  "pay_player",
  "collect",
  "rent",
  "buy_property",
  "build_house",
  "sell_house",
  "build_hotel",
  "sell_hotel",
  "mortgage",
  "redeem",
  "bankruptcy",
  "reversal",
] as const;
export type TxnKind = (typeof TXN_KINDS)[number];

// ---------------------------------------------------------------------------
// Row shapes — one per table in §7
// ---------------------------------------------------------------------------

/** §7 `games`. The banker's game. */
export type GameRow = {
  id: string;
  /** The Clerk user id (`sub`) of the banker. */
  host_id: string;
  /** 1–60 characters. */
  name: string;
  board_set: BoardSet;
  /** `$` or `£`, set from `board_set` on insert. */
  currency_symbol: string;
  /** 150000 by default: 1500.00. */
  starting_balance: MinorUnits;
  status: GameStatus;
  /** Set only once the game is `ended`. */
  winner_player_id: string | null;
  created_at: Timestamp;
  updated_at: Timestamp;
  ended_at: Timestamp | null;
};

/** §7 `players`. A guest at the table: a display name and nothing else (§9 rule 23). */
export type PlayerRow = {
  id: string;
  game_id: string;
  /** 1–24 characters, unique inside the game. */
  name: string;
  /** One of the eight classic tokens, unique inside the game. */
  token: string;
  /** A hex colour. */
  colour: string;
  /** Seat order around the table, 0–7. */
  sort_order: number;
  starting_balance: MinorUnits;
  status: PlayerStatus;
  /** The creditor after a bankruptcy, or null for the bank. */
  bankrupt_to_player_id: string | null;
  created_at: Timestamp;
};

/** §7 `board_spaces`. Static, seeded, identical in every game. */
export type BoardSpaceRow = {
  /** `us:39`, `uk:01`. */
  id: string;
  board_set: BoardSet;
  /** 0 (GO) to 39. */
  space_index: number;
  name: string;
  kind: SpaceKind;
  group_name: string | null;
  /** Null for a space nobody can own. */
  price: MinorUnits | null;
  house_cost: MinorUnits | null;
  mortgage_value: MinorUnits | null;
  rent_base: MinorUnits | null;
  rent_1: MinorUnits | null;
  rent_2: MinorUnits | null;
  rent_3: MinorUnits | null;
  rent_4: MinorUnits | null;
  rent_hotel: MinorUnits | null;
};

/** §7 `holdings`. One row per ownable space, per game. */
export type HoldingRow = {
  id: string;
  game_id: string;
  space_id: string;
  /** Null means unowned, or the bank after a bankruptcy. */
  owner_player_id: string | null;
  /** 0–4 houses; 5 means a hotel. */
  houses: number;
  mortgaged: boolean;
  /** Bumped on every change, for optimistic concurrency (§9 rule 10). */
  version: number;
};

/** §7 `transactions`. Append-only; a correction is a `reversal` row (§9 rule 6). */
export type TransactionRow = {
  id: string;
  game_id: string;
  kind: TxnKind;
  /** Null means the bank paid. */
  from_player_id: string | null;
  /** Null means the bank received. */
  to_player_id: string | null;
  /** Positive minor units; the direction is in the two player columns. */
  amount: MinorUnits;
  holding_id: string | null;
  /** Set when several rows are one action (a collect, a bankruptcy). */
  batch_id: string | null;
  memo: string | null;
  /** The row this one reverses. Unique: a row is reversed at most once. */
  reverses_transaction_id: string | null;
  idempotency_key: string;
  /** The Clerk user id that wrote it. */
  created_by: string;
  created_at: Timestamp;
};

/** §7 `player_balances`: the view, one row per player. A balance is never stored. */
export type PlayerBalanceRow = {
  player_id: string;
  game_id: string;
  /** `starting_balance + credits − debits` over the ledger. */
  balance: MinorUnits;
  is_negative: boolean;
};

// ---------------------------------------------------------------------------
// Composed shapes a screen reads (§6.2, §6.5, §6.6, §6.7, §8)
// ---------------------------------------------------------------------------

/** §2 step 2: the game list shows the game, its player count and when it was last played. */
export type GameListItem = GameRow & {
  player_count: number;
};

/** §2 step 6: a card is a player plus their balance from the view. */
export type PlayerCard = PlayerRow & Pick<PlayerBalanceRow, "balance" | "is_negative">;

/** §6.7: a holding with the space it is for, so the ledger can show the group and the price. */
export type HoldingWithSpace = HoldingRow & {
  space: BoardSpaceRow;
};

/** §8 `GET /api/games/[id]`: everything the table needs. */
export type GameDetail = {
  game: GameRow;
  players: PlayerCard[];
  holdings: HoldingWithSpace[];
  /** The last 50 ledger rows. */
  transactions: TransactionRow[];
};

// ---------------------------------------------------------------------------
// Request bodies (§8)
// ---------------------------------------------------------------------------

/** §8 `POST /api/games`. */
export type CreateGameRequest = {
  name: string;
  boardSet: BoardSet;
};

/** §8 `PATCH /api/games/[id]`. `status: "active"` seeds the holdings. */
export type UpdateGameRequest = {
  name?: string;
  status?: GameStatus;
  winnerPlayerId?: string;
};

/** §8 `POST /api/games/[id]/players`. `startingBalance` is not here: it is copied from the game. */
export type AddPlayerRequest = {
  name: string;
  token: string;
  colour: string;
};

/** §8 `PATCH /api/players/[id]`. `startingBalance` only while the game is `setup`. */
export type UpdatePlayerRequest = {
  name?: string;
  token?: string;
  colour?: string;
  sortOrder?: number;
  startingBalance?: MinorUnits;
};

/**
 * §8 `POST /api/games/[id]/transactions`.
 *
 * `kind` is one of the single-write movements: `pay_in` (the bank pays),
 * `pay_bank` (the bank receives), `pay_player` (one player pays another), `rent`.
 * A collect and a bankruptcy have their own routes, because they write a batch.
 */
export type CreateTransactionRequest = {
  kind: TxnKind;
  fromPlayerId?: string;
  toPlayerId?: string;
  amount: MinorUnits;
  memo?: string;
  idempotencyKey: string;
};

/** §8 `POST /api/games/[id]/collect`: several payers, one collector, one batch (§2 step 10). */
export type CollectRequest = {
  collectorPlayerId: string;
  payers: {
    playerId: string;
    amount: MinorUnits;
  }[];
  memo?: string;
  idempotencyKey: string;
};

/** §8 `POST /api/games/[id]/rent`. The app works the rent out; the client sends the dice total (§6.8). */
export type RentRequest = {
  holdingId: string;
  payerPlayerId: string;
  diceTotal?: number;
  idempotencyKey: string;
};

/** §8 `POST /api/games/[id]/holdings/[holdingId]`: buy the space from the board. */
export type BuyHoldingRequest = {
  action: "buy";
  playerId: string;
};

/** §8 `POST /api/holdings/[id]`: the six things that can happen to an owned space (§6.7). */
export type HoldingAction = Extract<
  TxnKind,
  | "build_house"
  | "sell_house"
  | "build_hotel"
  | "sell_hotel"
  | "mortgage"
  | "redeem"
>;

export type HoldingActionRequest = {
  action: HoldingAction;
  /** The version the client read; a stale one is refused with 409 (§9 rule 10). */
  version: number;
};

/** §8 `POST /api/games/[id]/bankruptcy`. A null creditor is the bank (§6.9). */
export type BankruptcyRequest = {
  playerId: string;
  creditorPlayerId: string | null;
  idempotencyKey: string;
};

/** §8 `POST /api/transactions/[id]/reverse`. A batch reverses as a batch (§6.6). */
export type ReverseTransactionRequest = {
  idempotencyKey: string;
};

// ---------------------------------------------------------------------------
// Response bodies (§8)
// ---------------------------------------------------------------------------

/** §8: what a money write returns — the rows it wrote, and the balances after it. */
export type TransactionResult = {
  transactions: TransactionRow[];
  balances: PlayerBalanceRow[];
};

/** §8 `POST /api/games/[id]/rent`: the rent, how it was worked out, and the row. */
export type RentResult = {
  rent: MinorUnits;
  /**
   * How the amount was reached, for the screen to show before it is confirmed
   * (§6.8). Shaped by the rent rules, not here: this is the amount and the row
   * the rent route must return, and the working is whatever `lib/rent.ts`
   * explains.
   */
  working: RentWorking;
  transaction: TransactionRow;
};

/** §6.8: streets pay by the rent table, railroads by the count held, utilities by the dice. */
export type RentWorking = {
  basis: Extract<SpaceKind, "street" | "railroad" | "utility">;
  /** Railroads and utilities: how many of the kind the owner holds. */
  ownedInGroup: number;
  /** Streets: rent is doubled on a full group with nothing mortgaged. */
  doubled: boolean;
  /** Utilities: the dice total the banker entered. */
  diceTotal: number | null;
};

/** §8 `POST .../holdings/[holdingId]` and `POST /api/holdings/[id]`: the space and the money. */
export type HoldingActionResult = {
  holding: HoldingRow;
  transaction: TransactionRow;
};

/** §8 `POST /api/games/[id]/bankruptcy`: the batch, the holdings after it, and the balances. */
export type BankruptcyResult = {
  transactions: TransactionRow[];
  holdings: HoldingRow[];
  balances: PlayerBalanceRow[];
};

/** §8: the error codes, one per status the section lists. */
export type ApiErrorCode =
  /** 400 validation */
  | "validation"
  /** 401 no session */
  | "no_session"
  /**
   * 403 a game that is not the caller's.
   *
   * **Nothing returns this today.** With the caller's own token, a game that is
   * not theirs and a game that does not exist are indistinguishable — RLS makes
   * the first invisible — so the games routes answer `404` for both, and §8 now
   * says so. The member stays because routes that *can* tell the two apart, or a
   * future one that looks a game up under a different identity, will want it; and
   * because removing a union member while another lane is mid-task against it
   * costs more than one unused value.
   */
  | "not_your_game"
  /** 404 missing */
  | "not_found"
  /** 409 conflict — already owned, game ended, duplicate name, stale version */
  | "conflict"
  /** 422 rule refused — an illegal build, a bankrupt player */
  | "rule_refused"
  /** 429 too many writes */
  | "too_many_writes"
  /**
   * 500 the server could not answer — the database refused or did not reply.
   * Not the caller's fault, and the message says so rather than blaming them for
   * something the server did.
   */
  | "server_error";

/** CLAUDE.md: every route handler returns `{ data }` or `{ error: { code, message } }`. */
export type ApiError = {
  error: {
    code: ApiErrorCode;
    /** Written for the person at the table, not for a log. */
    message: string;
  };
};

export type ApiResponse<T> = { data: T } | ApiError;
