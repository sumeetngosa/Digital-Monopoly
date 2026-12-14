import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  BOARD_MESSAGES,
  checkBuild,
  checkBuildHotel,
  checkBuildHouse,
  groupStanding,
  houseCost,
  isOwnable,
  mortgageValue,
  ownsWholeGroup,
  redeemCost,
  sellHouseBack,
  type BoardCheck,
} from "@/lib/board";
import type { BoardSet, BoardSpaceRow, HoldingWithSpace, SpaceKind } from "@/lib/types";

/**
 * P4T-T01: the board's rules (§6.7, §7).
 *
 * The fixture is the seeded migration, read rather than retyped, so a legal
 * build is judged against the data the app will run on: house costs, mortgage
 * values and the colour groups are the printed board's.
 */

const MIGRATIONS = join(process.cwd(), "supabase", "migrations");
const BOARD_DATA = readdirSync(MIGRATIONS)
  .filter((name) => name.endsWith("_board_data.sql"))
  .sort()
  .at(-1);

if (!BOARD_DATA) {
  throw new Error("the seeded board data migration is missing");
}

const MIGRATION = join(MIGRATIONS, BOARD_DATA);

const US_ROW =
  /^\s*\(\s*(\d+),\s*'([^']*)',\s*'([^']*)',\s*(null|'[^']*'),\s*(null|\d+),\s*(null|\d+),\s*(null|\d+),\s*(null|\d+),\s*(null|\d+),\s*(null|\d+),\s*(null|\d+),\s*(null|\d+),\s*(null|\d+)\),?\s*$/;
const UK_ROW = /^\s*\(\s*(\d+),\s*'([^']*)'\),?\s*$/;

function numberOrNull(text: string): number | null {
  return text === "null" ? null : Number(text);
}

function stringOrNull(text: string): string | null {
  return text === "null" ? null : text.slice(1, -1);
}

function between(sql: string, after: string, before: string): string {
  const start = sql.indexOf(after);
  const end = sql.indexOf(before, start);
  return sql.slice(start + after.length, end);
}

function loadBoard(): Record<BoardSet, BoardSpaceRow[]> {
  const sql = readFileSync(MIGRATION, "utf8");

  const us = between(sql, "from (values", ") as s (")
    .split("\n")
    .flatMap((line) => {
      const match = US_ROW.exec(line);
      if (!match) return [];

      const [
        ,
        index,
        name,
        kind,
        group,
        price,
        house,
        mortgage,
        base,
        one,
        two,
        three,
        four,
        hotel,
      ] = match;

      return [
        {
          id: `us:${index.padStart(2, "0")}`,
          board_set: "us" as const,
          space_index: Number(index),
          name,
          kind: kind as SpaceKind,
          group_name: stringOrNull(group),
          price: numberOrNull(price),
          house_cost: numberOrNull(house),
          mortgage_value: numberOrNull(mortgage),
          rent_base: numberOrNull(base),
          rent_1: numberOrNull(one),
          rent_2: numberOrNull(two),
          rent_3: numberOrNull(three),
          rent_4: numberOrNull(four),
          rent_hotel: numberOrNull(hotel),
        },
      ];
    });

  const byIndex = new Map(us.map((space) => [space.space_index, space]));

  const uk = between(sql, "join (values", ") as uk (")
    .split("\n")
    .flatMap((line) => {
      const match = UK_ROW.exec(line);
      if (!match) return [];

      const [, index, name] = match;
      const source = byIndex.get(Number(index));
      if (!source) return [];

      return [
        {
          ...source,
          id: `uk:${index.padStart(2, "0")}`,
          board_set: "uk" as const,
          name,
        },
      ];
    });

  return { us, uk };
}

const BOARD = loadBoard();
const SETS = ["us", "uk"] as const;
const OWNER = "player-owner";
const OTHER = "player-other";

function holding(
  space: BoardSpaceRow,
  owner: string | null,
  options: { houses?: number; mortgaged?: boolean } = {},
): HoldingWithSpace {
  return {
    id: `holding:${space.id}`,
    game_id: "game-1",
    space_id: space.id,
    owner_player_id: owner,
    houses: options.houses ?? 0,
    mortgaged: options.mortgaged ?? false,
    version: 1,
    space,
  };
}

function expectRefused(result: BoardCheck, message?: string): void {
  expect(result.allowed).toBe(false);
  if (result.allowed) throw new Error("expected a refusal");

  expect(result.code).toBe("rule_refused");
  if (message) {
    expect(result.message).toBe(message);
  }
}

/**
 * A game's holdings as §7 creates them: one row for every ownable space,
 * unowned until bought. A colour group is complete only when every street in
 * it is present, so the build checks get the whole game's holdings — the same
 * list the route reads.
 */
function gameHoldings(
  set: BoardSet,
  owned: {
    space: BoardSpaceRow;
    owner: string;
    houses?: number;
    mortgaged?: boolean;
  }[] = [],
): HoldingWithSpace[] {
  const byId = new Map(
    owned.map((entry) => [
      entry.space.id,
      holding(entry.space, entry.owner, {
        houses: entry.houses,
        mortgaged: entry.mortgaged,
      }),
    ]),
  );

  return BOARD[set]
    .filter(isOwnable)
    .map((space) => byId.get(space.id) ?? holding(space, null));
}

function brown(set: BoardSet): BoardSpaceRow[] {
  return BOARD[set].filter((space) => space.group_name === "Brown");
}

describe("what can be owned (the seeded board, §7)", () => {
  it("is a street, railroad or utility with a price, and nothing else", () => {
    for (const set of SETS) {
      for (const space of BOARD[set]) {
        expect(isOwnable(space), `${set} ${space.name}`).toBe(space.price !== null);
      }
    }
  });
});

describe("the deed's money (§6.7, §7)", () => {
  for (const set of SETS) {
    it(`${set}: house cost, sell-back, mortgage and redeem follow the row`, () => {
      for (const space of BOARD[set]) {
        if (space.kind === "street") {
          expect(houseCost(space), space.name).toBe(space.house_cost);
          expect(sellHouseBack(space), space.name).toBe((space.house_cost ?? 0) / 2);
        } else {
          expect(houseCost(space), space.name).toBeNull();
          expect(sellHouseBack(space), space.name).toBeNull();
        }

        if (space.price !== null) {
          expect(mortgageValue(space), space.name).toBe(space.mortgage_value);
          expect(space.mortgage_value, space.name).toBe(space.price / 2);
          expect(redeemCost(space), space.name).toBe(
            (space.mortgage_value ?? 0) + (space.mortgage_value ?? 0) / 10,
          );
        } else {
          expect(mortgageValue(space), space.name).toBeNull();
          expect(redeemCost(space), space.name).toBeNull();
        }
      }
    });
  }

  it("prints the anchors §6.7 names", () => {
    const mediterranean = BOARD.us[1];
    const boardwalk = BOARD.us[39];
    const oldKentRoad = BOARD.uk[1];
    const mayfair = BOARD.uk[39];

    expect(houseCost(mediterranean)).toBe(5000);
    expect(sellHouseBack(mediterranean)).toBe(2500);
    expect(mortgageValue(mediterranean)).toBe(3000);
    expect(redeemCost(mediterranean)).toBe(3300);

    expect(mortgageValue(boardwalk)).toBe(20000);
    expect(redeemCost(boardwalk)).toBe(22000);

    expect(oldKentRoad.price).toBe(6000);
    expect(mayfair.price).toBe(40000);
  });
});

describe("group standing (§6.7, §6.8)", () => {
  for (const set of SETS) {
    const group = brown(set);
    const [first, second] = group;

    it(`${set}: complete only when every street is owned, and notices a mortgage`, () => {
      const complete = groupStanding(
        first,
        group.map((space) => holding(space, OWNER)),
        OWNER,
      );

      expect(complete.members).toHaveLength(2);
      expect(complete.owned).toHaveLength(2);
      expect(complete.complete).toBe(true);
      expect(complete.anyMortgaged).toBe(false);
      expect(ownsWholeGroup(first, group.map((space) => holding(space, OWNER)), OWNER)).toBe(
        true,
      );

      const shared = groupStanding(
        first,
        [holding(first, OWNER), holding(second, OTHER)],
        OWNER,
      );
      expect(shared.complete).toBe(false);
      expect(shared.anyMortgaged).toBe(false);

      const mortgaged = groupStanding(
        first,
        [holding(first, OWNER), holding(second, OWNER, { mortgaged: true })],
        OWNER,
      );
      expect(mortgaged.complete).toBe(true);
      expect(mortgaged.anyMortgaged).toBe(true);
    });
  }
});

describe("legal building (§6.7)", () => {
  for (const set of SETS) {
    const group = brown(set);
    const [first, second] = group;

    it(`${set}: needs the whole group, and the space this player owns`, () => {
      expectRefused(
        checkBuildHouse({
          space: first,
          holdings: gameHoldings(set, [{ space: first, owner: OWNER }]),
          playerId: OWNER,
        }),
        BOARD_MESSAGES.groupIncomplete,
      );

      expectRefused(
        checkBuildHouse({
          space: first,
          holdings: gameHoldings(set, [{ space: second, owner: OWNER }]),
          playerId: OWNER,
        }),
        BOARD_MESSAGES.notOwner,
      );

      expectRefused(
        checkBuildHouse({
          space: first,
          holdings: gameHoldings(set, [
            { space: first, owner: OTHER },
            { space: second, owner: OTHER },
          ]),
          playerId: OWNER,
        }),
        BOARD_MESSAGES.notOwner,
      );
    });

    it(`${set}: builds evenly — never a second house before the group's first`, () => {
      expectRefused(
        checkBuildHouse({
          space: first,
          holdings: gameHoldings(set, [
            { space: first, owner: OWNER, houses: 1 },
            { space: second, owner: OWNER },
          ]),
          playerId: OWNER,
        }),
        BOARD_MESSAGES.notEven,
      );

      expect(
        checkBuildHouse({
          space: second,
          holdings: gameHoldings(set, [
            { space: first, owner: OWNER, houses: 1 },
            { space: second, owner: OWNER },
          ]),
          playerId: OWNER,
        }).allowed,
      ).toBe(true);

      expect(
        checkBuildHouse({
          space: first,
          holdings: gameHoldings(set, [
            { space: first, owner: OWNER },
            { space: second, owner: OWNER },
          ]),
          playerId: OWNER,
        }).allowed,
      ).toBe(true);
    });

    it(`${set}: four houses is the most, and a hotel replaces four`, () => {
      const four = gameHoldings(
        set,
        group.map((space) => ({ space, owner: OWNER, houses: 4 })),
      );

      expectRefused(
        checkBuildHouse({ space: first, holdings: four, playerId: OWNER }),
        BOARD_MESSAGES.housesAtMax,
      );

      expect(
        checkBuildHotel({ space: first, holdings: four, playerId: OWNER }).allowed,
      ).toBe(true);
      expect(
        checkBuildHotel({ space: second, holdings: four, playerId: OWNER }).allowed,
      ).toBe(true);

      const three = gameHoldings(
        set,
        group.map((space) => ({ space, owner: OWNER, houses: 3 })),
      );

      expectRefused(
        checkBuildHotel({ space: first, holdings: three, playerId: OWNER }),
        BOARD_MESSAGES.hotelNeedsFourHouses,
      );

      const hotel = gameHoldings(
        set,
        group.map((space) => ({ space, owner: OWNER, houses: 5 })),
      );

      expectRefused(
        checkBuildHouse({ space: first, holdings: hotel, playerId: OWNER }),
        BOARD_MESSAGES.hotelAlready,
      );
      expectRefused(
        checkBuildHotel({ space: first, holdings: hotel, playerId: OWNER }),
        BOARD_MESSAGES.hotelAlready,
      );
    });

    it(`${set}: a hotel also builds evenly — the group needs its four first`, () => {
      expectRefused(
        checkBuildHotel({
          space: first,
          holdings: gameHoldings(set, [
            { space: first, owner: OWNER, houses: 4 },
            { space: second, owner: OWNER, houses: 3 },
          ]),
          playerId: OWNER,
        }),
        BOARD_MESSAGES.notEven,
      );

      expectRefused(
        checkBuildHotel({
          space: second,
          holdings: gameHoldings(set, [
            { space: first, owner: OWNER, houses: 4 },
            { space: second, owner: OWNER, houses: 3 },
          ]),
          playerId: OWNER,
        }),
        BOARD_MESSAGES.hotelNeedsFourHouses,
      );
    });

    it(`${set}: nothing in the group may be mortgaged`, () => {
      expectRefused(
        checkBuildHouse({
          space: first,
          holdings: gameHoldings(set, [
            { space: first, owner: OWNER, mortgaged: true },
            { space: second, owner: OWNER },
          ]),
          playerId: OWNER,
        }),
        BOARD_MESSAGES.spaceMortgaged,
      );

      expectRefused(
        checkBuildHouse({
          space: first,
          holdings: gameHoldings(set, [
            { space: first, owner: OWNER },
            { space: second, owner: OWNER, mortgaged: true },
          ]),
          playerId: OWNER,
        }),
        BOARD_MESSAGES.groupMortgaged,
      );
    });

    it(`${set}: only a street takes houses`, () => {
      const railroad = BOARD[set].find((space) => space.kind === "railroad");

      expect(railroad).toBeDefined();
      if (!railroad) throw new Error("the board has no railroad");

      expectRefused(
        checkBuildHouse({
          space: railroad,
          holdings: gameHoldings(set, [{ space: railroad, owner: OWNER }]),
          playerId: OWNER,
        }),
        BOARD_MESSAGES.notStreet,
      );
    });

    it(`${set}: the action picks the same rule`, () => {
      const four = gameHoldings(
        set,
        group.map((space) => ({ space, owner: OWNER, houses: 4 })),
      );

      expect(checkBuild("build_house", { space: first, holdings: four, playerId: OWNER })).toEqual(
        checkBuildHouse({ space: first, holdings: four, playerId: OWNER }),
      );
      expect(checkBuild("build_hotel", { space: first, holdings: four, playerId: OWNER })).toEqual(
        checkBuildHotel({ space: first, holdings: four, playerId: OWNER }),
      );
    });
  }
});
