/**
 * The board's rules (§6.7, §7, §9 rule 4) — the parts that are not the
 * database's.
 *
 * Pure, like `lib/games.ts` and `lib/ledger.ts`: the ledger screen applies the
 * same checks the route will, so a button is disabled for the reason the route
 * would refuse it. Nothing here imports React or a server client, and nothing
 * here formats money — `lib/money.ts` is the only file allowed to (§13).
 *
 * Every number comes from the seeded `board_spaces` row (§7). A price, a house
 * cost or a rent written into a route or a component is the mistake §9 rule 4
 * is about, so the helpers take the row and read it.
 */

import { isOwnableSpace } from "@/lib/games";
import type {
  ApiErrorCode,
  BoardSpaceRow,
  HoldingWithSpace,
  MinorUnits,
} from "@/lib/types";

/** §7: a space can be owned when it has a price and is a street, railroad or utility. */
export function isOwnable(space: BoardSpaceRow): boolean {
  return space.price !== null && isOwnableSpace(space.kind);
}

export function isStreet(space: BoardSpaceRow): boolean {
  return space.kind === "street";
}

export function isRailroad(space: BoardSpaceRow): boolean {
  return space.kind === "railroad";
}

export function isUtility(space: BoardSpaceRow): boolean {
  return space.kind === "utility";
}

/** The holding for a space, or null before the game has one. */
export function holdingFor(
  space: BoardSpaceRow,
  holdings: HoldingWithSpace[],
): HoldingWithSpace | null {
  return holdings.find((holding) => holding.space_id === space.id) ?? null;
}

/**
 * The streets in the colour group this space belongs to, in board order.
 *
 * Railroads and utilities carry a `group_name` of "Station" and "Utility" (§7)
 * because the seeded data names every ownable space's group, but the rule this
 * file is about — a colour-group monopoly, and even building across it — is a
 * streets-only rule (§6.7, §6.8). A non-street answers with no members.
 */
export function groupMembers(
  space: BoardSpaceRow,
  holdings: HoldingWithSpace[],
): HoldingWithSpace[] {
  if (!isStreet(space) || space.group_name === null) {
    return [];
  }

  return holdings
    .filter(
      (holding) =>
        holding.space.kind === "street" &&
        holding.space.board_set === space.board_set &&
        holding.space.group_name === space.group_name,
    )
    .sort((a, b) => a.space.space_index - b.space.space_index);
}

/**
 * How a player stands in a colour group: the whole of §6.7's build test.
 *
 * `holdings` is the game's own list, one row per ownable space (§7) — the route
 * reads them all. Completeness is judged against the members *present*, so a
 * caller that passes only the spaces it happens to care about would see a
 * one-street group as a monopoly. Read the game's holdings, not a subset.
 */
export type GroupStanding = {
  /** Every street in the group, owned or not. */
  members: HoldingWithSpace[];
  /** The members this player owns. */
  owned: HoldingWithSpace[];
  /** True when the player holds every street in the group (§6.8's monopoly). */
  complete: boolean;
  /** True when any member is mortgaged — §6.7 forbids building, §6.8 forbids doubling. */
  anyMortgaged: boolean;
};

export function groupStanding(
  space: BoardSpaceRow,
  holdings: HoldingWithSpace[],
  ownerPlayerId: string | null,
): GroupStanding {
  const members = groupMembers(space, holdings);
  const owned =
    ownerPlayerId === null
      ? []
      : members.filter((holding) => holding.owner_player_id === ownerPlayerId);

  return {
    members,
    owned,
    complete: members.length > 0 && owned.length === members.length,
    anyMortgaged: members.some((holding) => holding.mortgaged),
  };
}

/** True when the owner holds every street in the colour group (§6.8). */
export function ownsWholeGroup(
  space: BoardSpaceRow,
  holdings: HoldingWithSpace[],
  ownerPlayerId: string | null,
): boolean {
  return groupStanding(space, holdings, ownerPlayerId).complete;
}

/**
 * A rule answered where the screen and the route can both read it — the same
 * shape `lib/ledger.ts` uses, so a refusal reads the same in either place.
 */
export type BoardCheck =
  | { allowed: true }
  | { allowed: false; code: ApiErrorCode; message: string };

/** The words the person at the table reads (§8). */
export const BOARD_MESSAGES = {
  notStreet: "Only a street can have houses on it.",
  notOwner: "That space belongs to another player.",
  spaceMortgaged: "A mortgaged space cannot be built on.",
  groupIncomplete: "You need every street in the colour group before building.",
  groupMortgaged: "You cannot build while a street in the group is mortgaged.",
  housesAtMax: "That street already has four houses — build a hotel instead.",
  hotelAlready: "That street already has a hotel.",
  hotelNeedsFourHouses: "A hotel replaces four houses, so that street needs four first.",
  notEven: "Build evenly: every street in the group needs a house first.",
} as const;

function refused(message: string): BoardCheck {
  return { allowed: false, code: "rule_refused", message };
}

export type BuildInput = {
  space: BoardSpaceRow;
  /** The game's holdings, each joined to its space (§7). */
  holdings: HoldingWithSpace[];
  /** The player the action is for. */
  playerId: string;
};

/**
 * The checks every build shares: the space is a street this player owns, the
 * group is complete and clear of mortgages (§6.7).
 *
 * Returns the target holding when the shared checks pass, so the caller only
 * adds the rule that belongs to it.
 */
function buildBase(
  input: BuildInput,
): { allowed: false; code: ApiErrorCode; message: string } | { holding: HoldingWithSpace; standing: GroupStanding } {
  const { space, holdings, playerId } = input;

  if (!isStreet(space)) {
    return { allowed: false, code: "rule_refused", message: BOARD_MESSAGES.notStreet };
  }

  const holding = holdingFor(space, holdings);

  if (!holding || holding.owner_player_id !== playerId) {
    return { allowed: false, code: "rule_refused", message: BOARD_MESSAGES.notOwner };
  }

  if (holding.mortgaged) {
    return { allowed: false, code: "rule_refused", message: BOARD_MESSAGES.spaceMortgaged };
  }

  const standing = groupStanding(space, holdings, playerId);

  if (!standing.complete) {
    return { allowed: false, code: "rule_refused", message: BOARD_MESSAGES.groupIncomplete };
  }

  if (standing.anyMortgaged) {
    return { allowed: false, code: "rule_refused", message: BOARD_MESSAGES.groupMortgaged };
  }

  return { holding, standing };
}

/**
 * Whether a house may be built on this street (§6.7): four at most, on every
 * other street of the group first, and none of them mortgaged.
 */
export function checkBuildHouse(input: BuildInput): BoardCheck {
  const base = buildBase(input);

  if ("allowed" in base) {
    return base;
  }

  const { holding, standing } = base;

  if (holding.houses === 5) {
    return refused(BOARD_MESSAGES.hotelAlready);
  }

  if (holding.houses >= 4) {
    return refused(BOARD_MESSAGES.housesAtMax);
  }

  // Even building: the target must be the street with the fewest houses, so a
  // second house never goes up before every street in the group has its first.
  const fewest = Math.min(...standing.members.map((member) => member.houses));

  if (holding.houses !== fewest) {
    return refused(BOARD_MESSAGES.notEven);
  }

  return { allowed: true };
}

/**
 * Whether a hotel may replace four houses on this street (§6.7): exactly four
 * houses here, and every other street in the group built up to four too.
 */
export function checkBuildHotel(input: BuildInput): BoardCheck {
  const base = buildBase(input);

  if ("allowed" in base) {
    return base;
  }

  const { holding, standing } = base;

  if (holding.houses === 5) {
    return refused(BOARD_MESSAGES.hotelAlready);
  }

  if (holding.houses !== 4) {
    return refused(BOARD_MESSAGES.hotelNeedsFourHouses);
  }

  const fewest = Math.min(...standing.members.map((member) => member.houses));

  if (fewest !== 4) {
    return refused(BOARD_MESSAGES.notEven);
  }

  return { allowed: true };
}

/** The two build actions `HoldingActionRequest` can carry (§8). */
export type BuildAction = "build_house" | "build_hotel";

export function checkBuild(action: BuildAction, input: BuildInput): BoardCheck {
  return action === "build_house" ? checkBuildHouse(input) : checkBuildHotel(input);
}

/**
 * The house cost printed on the deeds, in minor units (§7). Null when the space
 * cannot take houses.
 */
export function houseCost(space: BoardSpaceRow): MinorUnits | null {
  return isStreet(space) ? space.house_cost : null;
}

/**
 * Half the house cost, which is what selling a house returns (§6.7). A
 * half-minor-unit is not money that can be held, so an odd cost answers null
 * rather than being rounded — every seeded cost is even.
 */
export function sellHouseBack(space: BoardSpaceRow): MinorUnits | null {
  const cost = houseCost(space);

  if (cost === null || cost % 2 !== 0) {
    return null;
  }

  return cost / 2;
}

/** The mortgage value printed on the deed: half the price (§7). */
export function mortgageValue(space: BoardSpaceRow): MinorUnits | null {
  return isOwnable(space) ? space.mortgage_value : null;
}

/**
 * Redeeming a mortgage costs the mortgage value plus 10% (§6.7). The tenth is
 * rounded up to a whole minor unit so the amount stays an integer; every seeded
 * mortgage value divides by ten exactly.
 */
export function redeemCost(space: BoardSpaceRow): MinorUnits | null {
  const value = mortgageValue(space);

  if (value === null) {
    return null;
  }

  return value + Math.ceil(value / 10);
}
