/**
 * The ledger's rules (§6.4, §6.5, §7, §9) — the parts that are not the database's.
 *
 * Pure, like `lib/games.ts`: the screen applies these rules too, so a button can
 * be disabled for the same reason the route would refuse it. Nothing here parses
 * or formats money — `lib/money.ts` is the only file allowed to (§13), and this
 * one deals in minor units that have already been validated.
 *
 * **The direction of a movement is in its two ends, not in the kind** (§7). One
 * row is one movement: `pay_player` has both ends set, `pay_in` has no payer
 * because the bank paid, `pay_bank` has no payee because the bank received. §2's
 * steps 7–9 say so, and the product owner ruled it in Phase 1. Two rows for one
 * payment is the shape this file exists to prevent.
 */

import { GAME_MESSAGES, MONEY_MAX, isRecord, isUuid } from "@/lib/games";
import { TXN_KINDS } from "@/lib/types";
import type {
  ApiErrorCode,
  BankruptcyRequest,
  BankruptcyResult,
  GameStatus,
  HoldingRow,
  MinorUnits,
  PlayerRow,
  ReverseTransactionRequest,
  TransactionRow,
  TxnKind,
} from "@/lib/types";

/** The three flows of §2 steps 7–9, which this route writes. A collect has its own. */
export const MOVEMENT_KINDS = ["pay_in", "pay_bank", "pay_player"] as const;
export type MovementKind = (typeof MOVEMENT_KINDS)[number];

export function isMovementKind(value: unknown): value is MovementKind {
  return typeof value === "string" && (MOVEMENT_KINDS as readonly string[]).includes(value);
}

/** No key is capped in the schema, so this is a sanity bound and not a rule. */
export const IDEMPOTENCY_KEY_MAX_LENGTH = 200;

/** §7: a memo is at most 120 characters. */
export const MEMO_MAX_LENGTH = 120;

export const LEDGER_MESSAGES = {
  notYourGame: "That game belongs to another banker.",
  gameNotFound: "That game is not here.",
  gameNotStarted: "This game has not started yet, so no money can move.",
  gameEnded: "This game has ended, so nothing on it can change.",
  kindInvalid: "That is not one of the unit's three buttons.",
  amountInvalid: "An amount is a positive whole number of pence or cents, up to 1,000,000.00.",
  amountTooBig: "That is more than the unit can move at once: 1,000,000.00 at most.",
  keyRequired: "That write needs an idempotency key so a double tap cannot charge twice.",
  memoTooLong: `A note is at most ${MEMO_MAX_LENGTH} characters.`,
  payerRequired: "Say which player is paying.",
  payeeRequired: "Say which player is being paid.",
  samePlayer: "A player cannot pay themselves.",
  playerNotAtTable: "That player is not at this table.",
  playerIsOut: "That player is out of the game.",
  movementNotAllowed: "That movement does not fit the game as it stands.",
  payersRequired: "A collect needs at least one player paying.",
  payerInvalid: "Every payer in a collect needs a player and an amount.",
  payerTwice: "That player is in the collect twice.",
  collectorIsAPayer: "The player collecting cannot also be paying.",
} as const;

/** §8 `POST /api/games/[id]/bankruptcy`: the words for its body and its refusals. */
export const BANKRUPTCY_MESSAGES = {
  playerRequired: "Say which player is going out.",
  creditorInvalid:
    "Say who takes on the bankrupt player's property: another player's id, or nothing for the bank.",
  samePlayer: "A player cannot be their own creditor.",
  notFound: "That game is not here.",
  notActive: "This game is not being played, so nothing can change.",
  refused: "That bankruptcy cannot be declared right now.",
} as const;

/** §8 `POST /api/transactions/[id]/reverse`: the words for its refusals. */
export const REVERSAL_MESSAGES = {
  notFound: "That entry is not here.",
  gameNotActive: "This game is not being played, so nothing can change.",
  refused: "That entry cannot be reversed right now.",
} as const;

export type MovementCheck =
  | { allowed: true }
  | { allowed: false; code: ApiErrorCode; message: string };

const allowed: MovementCheck = { allowed: true };

function refused(code: ApiErrorCode, message: string): MovementCheck {
  return { allowed: false, code, message };
}

/**
 * §9 rule 9: a positive, whole number of minor units, at most 1,000,000.00.
 *
 * **Never a balance check.** §2 step 15 is explicit that a payment taking a
 * player below zero is not blocked by the unit: the screen shows the shortfall
 * and asks the banker to confirm, and then it goes through and the card carries
 * the negative flag. Refusing it here would break that flow, which is why this
 * function looks at the amount and nothing else.
 */
export type AmountCheck =
  | { allowed: true; amount: MinorUnits }
  | { allowed: false; code: ApiErrorCode; message: string };

export function checkAmount(amount: unknown): AmountCheck {
  if (typeof amount !== "number" || !Number.isInteger(amount) || amount <= 0) {
    return { allowed: false, code: "validation", message: LEDGER_MESSAGES.amountInvalid };
  }

  if (amount > MONEY_MAX) {
    return { allowed: false, code: "validation", message: LEDGER_MESSAGES.amountTooBig };
  }

  // The checked value is handed back rather than left for the caller to narrow
  // again: one place decides what an amount is, and the route uses its answer.
  return { allowed: true, amount };
}

/** The two ends of a movement, as they arrive from the client. */
export type MovementEnds = {
  fromPlayerId?: string | null;
  toPlayerId?: string | null;
};

/**
 * The game's own precondition for any movement (§6.2, §9 rule 21): it has to be
 * `active`. A game still in `setup` has no table to play at, and an ended one is
 * frozen.
 *
 * Separate from `checkMovement` because the route asks it as soon as the game is
 * read — a game that has not started should refuse before anybody's seat is
 * looked up, and the answer should not depend on which players the body named.
 */
export function checkGameStatus(status: GameStatus): MovementCheck {
  if (status === "ended") {
    return refused("conflict", LEDGER_MESSAGES.gameEnded);
  }

  if (status !== "active") {
    return refused("conflict", LEDGER_MESSAGES.gameNotStarted);
  }

  return allowed;
}

/**
 * Whether a movement fits the game as it stands (§6.4, §9 rules 13 and 21).
 *
 * The database enforces all of this too — the RPC re-reads the game's status and
 * the players' inside its own transaction, and RLS refuses an insert into a game
 * that is not `active`. This is not a second source of truth: it is the same rule
 * stated where the screen can read it, and where a refusal can be written for the
 * person at the table rather than for a log.
 */
export function checkMovement(input: {
  kind: MovementKind;
  gameStatus: GameStatus;
  ends: MovementEnds;
  players: PlayerRow[];
}): MovementCheck {
  const { kind, gameStatus, ends, players } = input;

  const status = checkGameStatus(gameStatus);

  if (!status.allowed) {
    return status;
  }

  const from = players.find((player) => player.id === ends.fromPlayerId) ?? null;
  const to = players.find((player) => player.id === ends.toPlayerId) ?? null;

  // Which end is required is the kind's whole meaning (§7):
  // pay_in  — the bank paid, so only a payee.
  // pay_bank — the bank received, so only a payer.
  // pay_player — both, and they are not the same person.
  if (kind === "pay_in") {
    if (!to) {
      return refused("rule_refused", LEDGER_MESSAGES.payeeRequired);
    }
  } else if (kind === "pay_bank") {
    if (!from) {
      return refused("rule_refused", LEDGER_MESSAGES.payerRequired);
    }
  } else {
    if (!from) {
      return refused("rule_refused", LEDGER_MESSAGES.payerRequired);
    }
    if (!to) {
      return refused("rule_refused", LEDGER_MESSAGES.payeeRequired);
    }
    if (from.id === to.id) {
      return refused("rule_refused", LEDGER_MESSAGES.samePlayer);
    }
  }

  // §6.9: a bankrupt player is out, and cannot transact again — on either end,
  // because being paid is transacting too.
  for (const end of [from, to]) {
    if (end && end.status !== "active") {
      return refused("rule_refused", LEDGER_MESSAGES.playerIsOut);
    }
  }

  return allowed;
}

/** A payer in a collect, as it arrives from the client (§8). */
export type CollectPayer = { playerId: string; amount: MinorUnits };

/**
 * Whether a collect fits the game as it stands (§2 step 10, §6.4).
 *
 * The RPC checks all of this inside its own transaction — the game's lock, its
 * status, the collector, each payer, a duplicate payer and a payer who is the
 * collector — and it is the authority. This is the same rule where the screen can
 * read it, and where a refusal can be written for the person at the table.
 *
 * **A collect of one payer is legal** and is not special-cased anywhere: it is a
 * payment with a batch id (§2 step 10's "the last payer" is also the first).
 */
export function checkCollect(input: {
  gameStatus: GameStatus;
  collectorPlayerId: string | null;
  payers: CollectPayer[];
  players: PlayerRow[];
}): MovementCheck {
  const { gameStatus, collectorPlayerId, payers, players } = input;

  const status = checkGameStatus(gameStatus);

  if (!status.allowed) {
    return status;
  }

  if (payers.length === 0) {
    return refused("rule_refused", LEDGER_MESSAGES.payersRequired);
  }

  const collector = players.find((player) => player.id === collectorPlayerId) ?? null;

  if (!collector) {
    return refused("rule_refused", LEDGER_MESSAGES.playerNotAtTable);
  }

  if (collector.status !== "active") {
    return refused("rule_refused", LEDGER_MESSAGES.playerIsOut);
  }

  const seen = new Set<string>();

  for (const payer of payers) {
    const player = players.find((candidate) => candidate.id === payer.playerId) ?? null;

    if (!player) {
      return refused("rule_refused", LEDGER_MESSAGES.playerNotAtTable);
    }

    if (player.status !== "active") {
      return refused("rule_refused", LEDGER_MESSAGES.playerIsOut);
    }

    if (payer.playerId === collector.id) {
      return refused("rule_refused", LEDGER_MESSAGES.collectorIsAPayer);
    }

    if (seen.has(payer.playerId)) {
      return refused("rule_refused", LEDGER_MESSAGES.payerTwice);
    }

    seen.add(payer.playerId);
  }

  return allowed;
}

export type BankruptcyBodyCheck =
  | { allowed: true; body: BankruptcyRequest }
  | { allowed: false; code: ApiErrorCode; message: string };

/**
 * §8's body for a bankruptcy: `{ playerId, creditorPlayerId, idempotencyKey }`.
 *
 * `creditorPlayerId` is required and may be `null` — null is the bank, and an
 * absent field is not "the bank", it is a body that did not say who takes on the
 * property. The client sends ids and a key; **never an amount and never a
 * property list** — the function moves whatever the ledger and the holdings say
 * (§9 rule 4).
 *
 * A creditor equal to the player is refused here, before anything is read: the
 * function refuses it too, but this is §8's 400 rather than a 422.
 */
export function checkBankruptcyBody(value: unknown): BankruptcyBodyCheck {
  if (!isRecord(value)) {
    return { allowed: false, code: "validation", message: GAME_MESSAGES.badRequest };
  }

  const playerId = value.playerId;

  if (!isUuid(playerId)) {
    return { allowed: false, code: "validation", message: BANKRUPTCY_MESSAGES.playerRequired };
  }

  const creditorPlayerId = value.creditorPlayerId;
  let creditor: string | null = null;

  if (creditorPlayerId !== null) {
    if (!isUuid(creditorPlayerId)) {
      return {
        allowed: false,
        code: "validation",
        message: BANKRUPTCY_MESSAGES.creditorInvalid,
      };
    }

    if (creditorPlayerId === playerId) {
      return { allowed: false, code: "validation", message: BANKRUPTCY_MESSAGES.samePlayer };
    }

    creditor = creditorPlayerId;
  }

  const idempotencyKey = value.idempotencyKey;

  if (
    typeof idempotencyKey !== "string" ||
    idempotencyKey.trim().length === 0 ||
    idempotencyKey.length > IDEMPOTENCY_KEY_MAX_LENGTH
  ) {
    return { allowed: false, code: "validation", message: LEDGER_MESSAGES.keyRequired };
  }

  return {
    allowed: true,
    body: { playerId, creditorPlayerId: creditor, idempotencyKey },
  };
}

export type ReverseBodyCheck =
  | { allowed: true; body: ReverseTransactionRequest }
  | { allowed: false; code: ApiErrorCode; message: string };

/**
 * §8's body for a reversal: `{ idempotencyKey }` and nothing else.
 *
 * There is no amount and no row id in the body — the entry to reverse is the
 * path's, and the opposite is whatever that row says (§6.6, §9 rule 6). The key
 * makes a double tap one reversal, not two.
 */
export function checkReverseBody(value: unknown): ReverseBodyCheck {
  if (!isRecord(value)) {
    return { allowed: false, code: "validation", message: GAME_MESSAGES.badRequest };
  }

  const idempotencyKey = value.idempotencyKey;

  if (
    typeof idempotencyKey !== "string" ||
    idempotencyKey.trim().length === 0 ||
    idempotencyKey.length > IDEMPOTENCY_KEY_MAX_LENGTH
  ) {
    return { allowed: false, code: "validation", message: LEDGER_MESSAGES.keyRequired };
  }

  return { allowed: true, body: { idempotencyKey } };
}

/**
 * The RPC's own refusals, as §8's codes, in one place for the routes that call a
 * money function. Its SQLSTATEs are the contract the migrations wrote down:
 * 22023 a bad argument, 42501 not the caller's game, P0002 no such game, 55000
 * the game is not active, P0001 a rule refused, 23505 a key already used.
 */
export function rpcRefusal(
  error: { code?: string; message?: string },
  fallbacks: { notFound: string; notActive: string; refused: string },
): { status: number; code: ApiErrorCode; message: string } {
  const message = error.message ?? fallbacks.refused;

  if (error.code === "22023") {
    return { status: 400, code: "validation", message };
  }

  if (error.code === "42501" || error.code === "P0002") {
    return { status: 404, code: "not_found", message: fallbacks.notFound };
  }

  if (error.code === "55000") {
    return { status: 409, code: "conflict", message: fallbacks.notActive };
  }

  if (error.code === "23505") {
    return { status: 409, code: "conflict", message };
  }

  if (error.code === "P0001") {
    return { status: 422, code: "rule_refused", message };
  }

  return { status: 500, code: "server_error", message: fallbacks.refused };
}

/** The row a movement writes, with the ends the kind implies. */
export function movementRow(input: {
  kind: MovementKind;
  gameId: string;
  ends: MovementEnds;
  amount: MinorUnits;
  memo: string | null;
  idempotencyKey: string;
  createdBy: string;
}): {
  game_id: string;
  kind: TxnKind;
  from_player_id: string | null;
  to_player_id: string | null;
  amount: MinorUnits;
  memo: string | null;
  idempotency_key: string;
  created_by: string;
} {
  const { kind, gameId, ends, amount, memo, idempotencyKey, createdBy } = input;

  return {
    game_id: gameId,
    kind,
    // The bank is the absent end, and which side it is on is the kind (§7).
    from_player_id: kind === "pay_in" ? null : (ends.fromPlayerId ?? null),
    to_player_id: kind === "pay_bank" ? null : (ends.toPlayerId ?? null),
    amount,
    memo,
    idempotency_key: idempotencyKey,
    created_by: createdBy,
  };
}

/** One end of a ledger line, as the history screen reads it (§6.5). */
export type LedgerParty = { playerId: string; name: string } | { bank: true };

/** A line of history: what happened, and to whom (§6.5). */
export type LedgerLine = {
  id: string;
  at: string;
  kind: TxnKind;
  /** Who paid. The bank when nobody did. */
  from: LedgerParty;
  /** Who received. The bank when nobody did. */
  to: LedgerParty;
  amount: MinorUnits;
  memo: string | null;
  batchId: string | null;
  /** Set when this row is itself a correction (§6.6). */
  reversesTransactionId: string | null;
  /** Set when another row corrects this one; the screen strikes it through. */
  reversedByTransactionId: string | null;
  /** The balance the viewed player was left with after this line, when asked for. */
  runningBalance: MinorUnits | null;
};

/**
 * The history the screen reads (§6.5): every movement, who paid, who received,
 * how much, and — when a player is being viewed — the balance that line left
 * them with.
 *
 * `rows` are expected newest-first, which is how the route reads them; the
 * running balance is therefore walked oldest-first and attached back, so the
 * arithmetic follows the ledger's own order rather than the screen's.
 */
export function ledgerLines(
  rows: TransactionRow[],
  players: PlayerRow[],
  options: { forPlayerId?: string; openingBalance?: MinorUnits } = {},
): LedgerLine[] {
  const byId = new Map(players.map((player) => [player.id, player]));

  const party = (playerId: string | null): LedgerParty => {
    const player = playerId ? byId.get(playerId) : undefined;

    return player ? { playerId: player.id, name: player.name } : { bank: true };
  };

  const reversedBy = new Map<string, string>();

  for (const row of rows) {
    if (row.reverses_transaction_id) {
      reversedBy.set(row.reverses_transaction_id, row.id);
    }
  }

  const oldestFirst = [...rows].sort((a, b) => a.created_at.localeCompare(b.created_at));

  const running = new Map<string, MinorUnits>();
  let balance = options.openingBalance ?? 0;
  const viewed = options.forPlayerId ?? null;

  for (const row of oldestFirst) {
    if (viewed) {
      if (row.to_player_id === viewed) balance += row.amount;
      if (row.from_player_id === viewed) balance -= row.amount;
    }

    running.set(row.id, balance);
  }

  return rows.map((row) => ({
    id: row.id,
    at: row.created_at,
    kind: row.kind,
    from: party(row.from_player_id),
    to: party(row.to_player_id),
    amount: row.amount,
    memo: row.memo,
    batchId: row.batch_id,
    reversesTransactionId: row.reverses_transaction_id,
    reversedByTransactionId: reversedBy.get(row.id) ?? null,
    runningBalance: viewed ? (running.get(row.id) ?? null) : null,
  }));
}

/**
 * A ledger row, checked field by field rather than asserted.
 *
 * The rows this route returns come out of a `jsonb` function, so they are
 * `unknown` until somebody looks. A cast here would be the project's rule about
 * contracts undone at the one boundary where the data is least trustworthy.
 */
function isTransactionRow(value: unknown): value is TransactionRow {
  if (!isRecord(value)) return false;

  const ends = ["holding_id", "batch_id", "memo", "reverses_transaction_id"];
  const strings = ["id", "game_id", "created_at", "idempotency_key", "created_by"];

  if (!strings.every((field) => typeof value[field] === "string")) return false;
  if (!ends.every((field) => value[field] === null || typeof value[field] === "string")) {
    return false;
  }

  const parties = ["from_player_id", "to_player_id"];
  if (!parties.every((field) => value[field] === null || typeof value[field] === "string")) {
    return false;
  }

  return (
    typeof value.amount === "number" &&
    typeof value.kind === "string" &&
    (TXN_KINDS as readonly string[]).includes(value.kind)
  );
}

/**
 * The rows the RPC wrote, checked rather than trusted.
 *
 * `public.pay_player` returns `jsonb` and a jsonb function can answer with
 * anything at all, so this is the boundary where that stops being somebody
 * else's problem: a shape that does not match is a refusal to answer, not
 * something to paper over with a cast.
 *
 * The balances it also returns are deliberately not read here. The route answers
 * with the balances from `player_balances` — the view is the single source for a
 * balance (§9 rule 5), and reading it in one place means the RPC's copy and the
 * route's answer can never disagree.
 */
export function readTransactionResult(value: unknown): TransactionRow[] | null {
  if (!isRecord(value)) return null;

  const { transactions } = value;

  if (!Array.isArray(transactions) || !transactions.every(isTransactionRow)) return null;

  return transactions;
}

// ---------------------------------------------------------------------------
// Bankruptcy (§6.9, §8 `POST /api/games/[id]/bankruptcy`)
// ---------------------------------------------------------------------------

/** A row of §7's `holdings`, checked field by field rather than asserted. */
function isHoldingRow(value: unknown): value is HoldingRow {
  if (!isRecord(value)) return false;

  return (
    typeof value.id === "string" &&
    typeof value.game_id === "string" &&
    typeof value.space_id === "string" &&
    (value.owner_player_id === null || typeof value.owner_player_id === "string") &&
    typeof value.houses === "number" &&
    typeof value.mortgaged === "boolean" &&
    typeof value.version === "number"
  );
}

/** §8 `BankruptcyResult` without the balances: those are read from the view. */
export type BankruptcyOutcome = Pick<BankruptcyResult, "transactions" | "holdings">;

/**
 * `bankrupt_player`'s answer, read rather than trusted.
 *
 * The function returns `jsonb`, so this is the boundary where that stops being
 * somebody else's problem. Its `balances` are not read here: the route reads the
 * `player_balances` view for those, which is the single source of a balance
 * (§9 rule 5), exactly as the collect route does.
 *
 * The rows have to describe **this** bankruptcy (§6.9): every transaction is a
 * `bankruptcy` row in this game, under the client's key, in one batch; exactly
 * one of its ends is the outgoing player, and the other is the creditor — the
 * bank when that end is absent. Every holding the function answers with is in
 * this game, owned by the creditor after the move, and — when the creditor is
 * the bank — has lost its houses.
 *
 * A bankruptcy that moved no cash answers with no transactions; that is §6.9's
 * "a negative balance the bank absorbs" and "a balance of zero", and it is a
 * valid answer, not a broken one. The repeat path answers with the player's
 * current holdings (none, after the move), which is also valid.
 */
export function readBankruptcyOutcome(
  value: unknown,
  expected: {
    gameId: string;
    playerId: string;
    creditorPlayerId: string | null;
    idempotencyKey: string;
  },
): BankruptcyOutcome | null {
  if (!isRecord(value)) return null;

  const transactions = readTransactionResult(value);

  if (!transactions) return null;

  const { holdings } = value;

  if (!Array.isArray(holdings) || !holdings.every(isHoldingRow)) return null;

  if (
    !holdings.every(
      (holding) =>
        holding.game_id === expected.gameId &&
        holding.owner_player_id === expected.creditorPlayerId,
    )
  ) {
    return null;
  }

  // §6.9: to the bank, the houses are simply gone.
  if (
    expected.creditorPlayerId === null &&
    holdings.some((holding) => holding.houses !== 0)
  ) {
    return null;
  }

  let batchId: string | null = null;

  for (const row of transactions) {
    if (row.kind !== "bankruptcy") return null;
    if (row.game_id !== expected.gameId) return null;
    if (row.amount <= 0) return null;
    if (row.batch_id === null) return null;
    if (row.idempotency_key !== expected.idempotencyKey) return null;

    if (batchId === null) {
      batchId = row.batch_id;
    } else if (row.batch_id !== batchId) {
      return null;
    }

    // §6.9's direction: one end is the outgoing player, the other is the
    // creditor (or the bank, when that end is absent).
    const playerIsFrom = row.from_player_id === expected.playerId;
    const playerIsTo = row.to_player_id === expected.playerId;

    if (playerIsFrom === playerIsTo) return null;

    const otherEnd = playerIsFrom ? row.to_player_id : row.from_player_id;

    if (otherEnd !== expected.creditorPlayerId) return null;
  }

  return { transactions, holdings };
}

/**
 * `reverse_transaction`'s answer, read rather than trusted (§6.6, §8).
 *
 * The function returns `jsonb`, so this is the boundary where that stops being
 * somebody else's problem. Its `balances` are not read here: the route reads
 * `player_balances` for those, as the other money routes do (§9 rule 5).
 *
 * The rows have to describe **this** reversal: every row is a `reversal` in one
 * game, under one new batch, each reversing a different original; the entry the
 * route named is among them (a batch reversal includes it). A shape that is not
 * that is a refusal to answer, never a cast.
 */
export function readReverseResult(
  value: unknown,
  transactionId: string,
): TransactionRow[] | null {
  const rows = readTransactionResult(value);

  if (!rows || rows.length === 0) return null;

  const gameId = rows[0].game_id;
  const reversed = new Set<string>();
  let batchId: string | null = null;

  for (const row of rows) {
    if (row.kind !== "reversal") return null;
    if (row.game_id !== gameId) return null;
    if (row.amount <= 0) return null;
    if (row.batch_id === null) return null;
    if (row.reverses_transaction_id === null) return null;

    // A row reverses once, and two rows in one answer cannot reverse the same
    // original (§7's unique key).
    if (reversed.has(row.reverses_transaction_id)) return null;
    reversed.add(row.reverses_transaction_id);

    if (batchId === null) {
      batchId = row.batch_id;
    } else if (row.batch_id !== batchId) {
      return null;
    }
  }

  // The reversal the route asked for, or its batch, has to be in the answer.
  if (!reversed.has(transactionId)) return null;

  return rows;
}
