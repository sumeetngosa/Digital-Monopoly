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
  HoldingActionResult,
  HoldingRow,
} from "@/lib/types";

export const HOLDING_MESSAGES = {
  notFound: "That space is not here.",
  actionInvalid: "That is not something the unit can do to a space.",
  playerRequired: "Say which player is buying.",
  gameNotActive: "This game is not being played, so nothing can change.",
  buyRefused: "That space cannot be bought right now.",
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
