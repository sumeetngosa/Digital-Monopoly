/**
 * The holding's server-side rules (§6.7, §8) — the parts the route owns.
 *
 * The buy itself is one Postgres function (§9 rules 10–12), so what is here is
 * the edge around it: §8's body checked before anything is read, the words a
 * refusal uses, and the boundary where the function's `jsonb` becomes the typed
 * `HoldingActionResult`. Nothing here redefines a contract type; it reads the
 * ones in `lib/types.ts`.
 */

import { isRecord, isUuid } from "@/lib/games";
import { readTransactionResult } from "@/lib/ledger";
import type {
  ApiErrorCode,
  BuyHoldingRequest,
  HoldingAction,
  HoldingActionRequest,
  HoldingActionResult,
  HoldingRow,
} from "@/lib/types";

export const HOLDING_MESSAGES = {
  notFound: "That space is not here.",
  actionInvalid: "That is not something the unit can do to a space.",
  playerRequired: "Say which player is buying.",
  versionRequired: "That request did not carry the version of the space you saw.",
  gameNotActive: "This game is not being played, so nothing can change.",
  buyRefused: "That space cannot be bought right now.",
  actionRefused: "That change cannot be made to that space right now.",
} as const;

export type BuyBodyCheck =
  | { allowed: true; body: BuyHoldingRequest }
  | { allowed: false; code: ApiErrorCode; message: string };

/**
 * §8's body for buying: exactly `{ action: "buy", playerId }`.
 *
 * There is deliberately no amount field to check. The price is the board's and
 * the function reads it (§9 rule 4); a number sent here has nowhere to go.
 */
export function checkBuyBody(value: unknown): BuyBodyCheck {
  if (!isRecord(value) || value.action !== "buy") {
    return { allowed: false, code: "validation", message: HOLDING_MESSAGES.actionInvalid };
  }

  const playerId = value.playerId;

  if (!isUuid(playerId)) {
    return { allowed: false, code: "validation", message: HOLDING_MESSAGES.playerRequired };
  }

  return { allowed: true, body: { action: "buy", playerId } };
}

/** The six actions §8's `POST /api/holdings/[id]` accepts, from `HoldingAction`. */
export const HOLDING_ACTIONS = [
  "build_house",
  "sell_house",
  "build_hotel",
  "sell_hotel",
  "mortgage",
  "redeem",
] as const satisfies readonly HoldingAction[];

export function isHoldingAction(value: unknown): value is HoldingAction {
  return (
    typeof value === "string" &&
    (HOLDING_ACTIONS as readonly string[]).includes(value)
  );
}

export type HoldingActionBodyCheck =
  | { allowed: true; body: HoldingActionRequest }
  | { allowed: false; code: ApiErrorCode; message: string };

/**
 * §8's body for an action on an owned space: `{ action, version }`.
 *
 * The version is the one the screen read; the function refuses a stale one
 * (§9 rule 10). An unknown action is a validation refusal, not a guess at what
 * the caller meant.
 */
export function checkHoldingActionBody(value: unknown): HoldingActionBodyCheck {
  if (!isRecord(value)) {
    return { allowed: false, code: "validation", message: HOLDING_MESSAGES.actionInvalid };
  }

  const action = value.action;

  if (!isHoldingAction(action)) {
    return { allowed: false, code: "validation", message: HOLDING_MESSAGES.actionInvalid };
  }

  const version = value.version;

  if (typeof version !== "number" || !Number.isInteger(version) || version < 1) {
    return { allowed: false, code: "validation", message: HOLDING_MESSAGES.versionRequired };
  }

  return { allowed: true, body: { action, version } };
}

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

/**
 * §8 `HoldingActionResult`, read out of the function's answer.
 *
 * `buy_holding` returns `jsonb`, and a jsonb function can answer with anything at
 * all, so this is the boundary where that stops being somebody else's problem.
 * The ledger row is read by `lib/ledger.ts`'s own validator rather than a second
 * copy of it; besides the shapes, the answer has to describe **one** purchase:
 * the transaction is a `buy_property` for this holding, the bank is its absent
 * end, and its payer is the holding's new owner.
 */
export function readHoldingActionResult(value: unknown): HoldingActionResult | null {
  if (!isRecord(value)) return null;

  const { holding, transaction } = value;

  if (!isHoldingRow(holding)) return null;

  const rows = readTransactionResult({ transactions: [transaction] });

  if (!rows || rows.length !== 1) return null;

  const row = rows[0];

  if (row.kind !== "buy_property") return null;
  if (row.game_id !== holding.game_id) return null;
  if (row.holding_id !== holding.id) return null;
  if (row.to_player_id !== null) return null;
  if (holding.owner_player_id === null) return null;
  if (row.from_player_id !== holding.owner_player_id) return null;

  return { holding, transaction: row };
}

/**
 * §8 `HoldingActionResult` for the six holding actions, read out of
 * `apply_holding_action`'s answer.
 *
 * The same boundary as the buy reader: the rows are checked rather than cast,
 * the ledger row is read by `lib/ledger.ts`'s own validator, and the answer has
 * to describe the action that was asked for. The direction follows §7 — a build
 * or a redeem debits the owner, a sell or a mortgage pays them — and the row is
 * for this holding, in this game, for a positive amount.
 */
export function readHoldingActionOutcome(value: unknown): HoldingActionResult | null {
  if (!isRecord(value)) return null;

  const { holding, transaction } = value;

  if (!isHoldingRow(holding)) return null;
  if (holding.owner_player_id === null) return null;

  const rows = readTransactionResult({ transactions: [transaction] });

  if (!rows || rows.length !== 1) return null;

  const row = rows[0];
  const kind = row.kind;

  if (!isHoldingAction(kind)) return null;
  if (row.game_id !== holding.game_id) return null;
  if (row.holding_id !== holding.id) return null;
  if (!(row.amount > 0)) return null;

  const bankReceived =
    row.from_player_id === holding.owner_player_id && row.to_player_id === null;
  const bankPaid =
    row.from_player_id === null && row.to_player_id === holding.owner_player_id;

  switch (kind) {
    case "build_house":
    case "build_hotel":
    case "redeem":
      return bankReceived ? { holding, transaction: row } : null;
    case "sell_house":
    case "sell_hotel":
    case "mortgage":
      return bankPaid ? { holding, transaction: row } : null;
    default:
      return null;
  }
}
