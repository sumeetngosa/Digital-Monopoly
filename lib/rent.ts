/**
 * Rent, worked out from the board and the holdings (§6.8, §7, §9 rule 12).
 *
 * Pure, like `lib/board.ts`: the rent route computes with this, and so can the
 * charge screen, so the amount the banker is shown before confirming is the
 * same amount the server writes. Nothing here reads a rent from the request —
 * the board row supplies the table and the holdings supply the houses and the
 * mortgage (§9 rule 4).
 *
 * Every amount is a whole number of minor units. `lib/money.ts` is the only
 * file that formats one.
 */

import { groupStanding, holdingFor, isOwnable } from "@/lib/board";
import { GAME_MESSAGES, isRecord, isUuid } from "@/lib/games";
import {
  IDEMPOTENCY_KEY_MAX_LENGTH,
  LEDGER_MESSAGES,
  readTransactionResult,
} from "@/lib/ledger";
import type {
  ApiErrorCode,
  BoardSpaceRow,
  HoldingWithSpace,
  MinorUnits,
  RentRequest,
  RentResult,
  RentWorking,
} from "@/lib/types";

/**
 * §6.8: a railroad pays 25 / 50 / 100 / 200 by how many of the four the owner
 * holds. The document writes the major-unit figures; the seeded board and the
 * ledger are in minor units, so the table is ×100. Index is the count held.
 */
export const RAILROAD_RENTS: readonly MinorUnits[] = [0, 2500, 5000, 10000, 20000];

/** §6.8: a utility is 4× the dice total, or 10× when the owner holds both. */
export const UTILITY_MULTIPLIER_SINGLE = 4;
export const UTILITY_MULTIPLIER_BOTH = 10;

/** Two dice: the lowest total is 2 and the highest is 12. */
export const DICE_TOTAL_MIN = 2;
export const DICE_TOTAL_MAX = 12;

export const RENT_MESSAGES = {
  notOwnable: "That space does not charge rent.",
  notOwned: "Nobody owns that space, so there is no rent to collect.",
  diceRequired: `A utility's rent is the dice total times four, so enter a total of ${DICE_TOTAL_MIN} to ${DICE_TOTAL_MAX}.`,
  streetMissing: "The board is missing that street's rent. Try again in a moment.",
  mortgaged: "That space is mortgaged, so no rent is due.",
  idsRequired: "Say which space and which player is paying the rent.",
  notFound: "That space is not here.",
  gameNotActive: "This game is not being played, so nothing can change.",
  refused: "That rent cannot be charged right now.",
} as const;

/** `POST /api/games/[id]/rent`'s two inputs beyond the ids (§8). */
export type RentInput = {
  space: BoardSpaceRow;
  /** The game's holdings, each joined to its space (§7). */
  holdings: HoldingWithSpace[];
  /** Utilities only: the dice total the banker entered (§6.8). */
  diceTotal?: number | null;
};

/**
 * The rent, and the working shaped exactly as `RentWorking` in the contract
 * (§8) so the screen can show how the amount was reached before it is charged.
 */
export type RentComputation =
  | { allowed: true; rent: MinorUnits; working: RentWorking }
  | { allowed: false; code: ApiErrorCode; message: string };

/** A dice total the unit can work with: a whole number from two dice. */
export function isValidDiceTotal(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= DICE_TOTAL_MIN &&
    value <= DICE_TOTAL_MAX
  );
}

/** §6.8: the printed table is indexed by houses, with 5 meaning a hotel. */
function streetRent(space: BoardSpaceRow, houses: number): MinorUnits | null {
  switch (houses) {
    case 0:
      return space.rent_base;
    case 1:
      return space.rent_1;
    case 2:
      return space.rent_2;
    case 3:
      return space.rent_3;
    case 4:
      return space.rent_4;
    case 5:
      return space.rent_hotel;
    default:
      return null;
  }
}

function countOwned(
  holdings: HoldingWithSpace[],
  kind: "railroad" | "utility",
  ownerPlayerId: string,
): number {
  return holdings.filter(
    (holding) =>
      holding.space.kind === kind && holding.owner_player_id === ownerPlayerId,
  ).length;
}

function refused(message: string, code: ApiErrorCode = "rule_refused"): RentComputation {
  return { allowed: false, code, message };
}

/**
 * Works out the rent for one space (§6.8).
 *
 * - A street pays its printed table; an unimproved lot (no houses) is doubled
 *   when the owner holds every space in a complete, unmortgaged colour group.
 *   With houses or a hotel, the printed table stands.
 * - A railroad pays by how many of the four the owner holds.
 * - A utility asks for the dice total and pays 4×, or 10× for both.
 * - A mortgaged space charges nothing.
 */
export function computeRent(input: RentInput): RentComputation {
  const { space, holdings, diceTotal } = input;

  if (!isOwnable(space)) {
    return refused(RENT_MESSAGES.notOwnable);
  }

  const holding = holdingFor(space, holdings);
  const owner = holding?.owner_player_id ?? null;

  if (!holding || owner === null) {
    return refused(RENT_MESSAGES.notOwned);
  }

  if (space.kind === "street") {
    const standing = groupStanding(space, holdings, owner);

    // §6.8: a mortgaged space charges nothing. The working still says how the
    // group stands, but there is no doubling on an amount of zero.
    if (holding.mortgaged) {
      return {
        allowed: true,
        rent: 0,
        working: {
          basis: "street",
          ownedInGroup: standing.owned.length,
          doubled: false,
          diceTotal: null,
        },
      };
    }

    const printed = streetRent(space, holding.houses);

    if (printed === null) {
      return refused(RENT_MESSAGES.streetMissing, "server_error");
    }

    const doubled =
      holding.houses === 0 && standing.complete && !standing.anyMortgaged;

    return {
      allowed: true,
      rent: doubled ? printed * 2 : printed,
      working: {
        basis: "street",
        ownedInGroup: standing.owned.length,
        doubled,
        diceTotal: null,
      },
    };
  }

  if (space.kind === "railroad") {
    const owned = countOwned(holdings, "railroad", owner);

    return {
      allowed: true,
      rent: holding.mortgaged ? 0 : RAILROAD_RENTS[Math.min(owned, 4)],
      working: {
        basis: "railroad",
        ownedInGroup: owned,
        doubled: false,
        diceTotal: null,
      },
    };
  }

  const owned = countOwned(holdings, "utility", owner);

  if (holding.mortgaged) {
    return {
      allowed: true,
      rent: 0,
      working: {
        basis: "utility",
        ownedInGroup: owned,
        doubled: false,
        diceTotal: isValidDiceTotal(diceTotal) ? diceTotal : null,
      },
    };
  }

  if (!isValidDiceTotal(diceTotal)) {
    return refused(RENT_MESSAGES.diceRequired, "validation");
  }

  const multiplier = owned >= 2 ? UTILITY_MULTIPLIER_BOTH : UTILITY_MULTIPLIER_SINGLE;

  return {
    allowed: true,
    rent: diceTotal * multiplier * 100,
    working: {
      basis: "utility",
      ownedInGroup: owned,
      doubled: false,
      diceTotal,
    },
  };
}

// ---------------------------------------------------------------------------
// The route's edge: §8's body, and the function's answer read rather than cast.
// ---------------------------------------------------------------------------

export type RentBodyCheck =
  | { allowed: true; body: RentRequest }
  | { allowed: false; code: ApiErrorCode; message: string };

/**
 * §8's body for charging rent: `{ holdingId, payerPlayerId, diceTotal?, idempotencyKey }`.
 *
 * There is deliberately no amount field. The rent is the board's and the
 * function works it out (§9 rule 4); a number sent here has nowhere to go.
 *
 * `diceTotal` is optional here because only a utility needs it, and this check
 * does not know the space's kind without reading the database. When it is
 * present it must be a total two dice can make; the function refuses a utility
 * that arrived without one, which is what makes a street's absent total right
 * and a utility's absent total a refusal.
 */
export function checkRentBody(value: unknown): RentBodyCheck {
  if (!isRecord(value)) {
    return { allowed: false, code: "validation", message: GAME_MESSAGES.badRequest };
  }

  const { holdingId, payerPlayerId, diceTotal, idempotencyKey } = value;

  if (!isUuid(holdingId) || !isUuid(payerPlayerId)) {
    return { allowed: false, code: "validation", message: RENT_MESSAGES.idsRequired };
  }

  if (
    typeof idempotencyKey !== "string" ||
    idempotencyKey.trim().length === 0 ||
    idempotencyKey.length > IDEMPOTENCY_KEY_MAX_LENGTH
  ) {
    return { allowed: false, code: "validation", message: LEDGER_MESSAGES.keyRequired };
  }

  const body: RentRequest = { holdingId, payerPlayerId, idempotencyKey };

  if (diceTotal !== undefined && diceTotal !== null) {
    if (!isValidDiceTotal(diceTotal)) {
      return { allowed: false, code: "validation", message: RENT_MESSAGES.diceRequired };
    }

    body.diceTotal = diceTotal;
  }

  return { allowed: true, body };
}

/** §6.8's `RentWorking`, checked field by field rather than asserted. */
function isRentWorking(value: unknown): value is RentWorking {
  if (!isRecord(value)) return false;

  if (value.basis !== "street" && value.basis !== "railroad" && value.basis !== "utility") {
    return false;
  }

  if (
    typeof value.ownedInGroup !== "number" ||
    !Number.isInteger(value.ownedInGroup) ||
    value.ownedInGroup < 0
  ) {
    return false;
  }

  if (typeof value.doubled !== "boolean") return false;

  if (
    value.diceTotal !== null &&
    (typeof value.diceTotal !== "number" || !Number.isInteger(value.diceTotal))
  ) {
    return false;
  }

  // Only a utility carries a dice total, and only a street can be doubled (§6.8).
  if (value.basis === "utility" && value.diceTotal === null) return false;
  if (value.basis !== "utility" && value.diceTotal !== null) return false;
  if (value.basis !== "street" && value.doubled) return false;

  return true;
}

/**
 * §8's `RentResult`, read out of `charge_rent`'s answer.
 *
 * `charge_rent` returns `jsonb`, and a jsonb function can answer with anything at
 * all, so this is the boundary where that stops being somebody else's problem.
 * The ledger row is read by `lib/ledger.ts`'s own validator rather than a second
 * copy of it; besides the shapes, the answer has to describe **one** rent: a
 * `rent` row, for a holding, in the game the route resolved, with both a payer
 * and an owner, for exactly the amount in `rent`, and a working that explains
 * that amount by §6.8's rules.
 */
export function readRentResult(value: unknown, gameId?: string): RentResult | null {
  if (!isRecord(value)) return null;

  const { rent, working, transaction } = value;

  if (typeof rent !== "number" || !Number.isInteger(rent) || rent <= 0) return null;
  if (!isRentWorking(working)) return null;

  const rows = readTransactionResult({ transactions: [transaction] });

  if (!rows || rows.length !== 1) return null;

  const row = rows[0];

  if (row.kind !== "rent") return null;
  if (row.amount !== rent) return null;
  if (gameId !== undefined && row.game_id !== gameId) return null;
  if (row.holding_id === null) return null;
  if (row.from_player_id === null || row.to_player_id === null) return null;
  if (row.from_player_id === row.to_player_id) return null;

  // The working has to reach the amount it is explaining: a railroad pays by the
  // count and a utility by the dice, and neither may disagree with the row.
  if (working.basis === "railroad") {
    const printed = RAILROAD_RENTS[Math.min(working.ownedInGroup, 4)];

    if (rent !== printed) return null;
  }

  if (working.basis === "utility") {
    if (working.diceTotal === null) return null;

    const multiplier =
      working.ownedInGroup >= 2 ? UTILITY_MULTIPLIER_BOTH : UTILITY_MULTIPLIER_SINGLE;

    if (rent !== working.diceTotal * multiplier * 100) return null;
  }

  return { rent, working, transaction: row };
}
