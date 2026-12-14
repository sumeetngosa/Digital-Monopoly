import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { isOwnable } from "@/lib/board";
import {
  computeRent,
  isValidDiceTotal,
  RAILROAD_RENTS,
  type RentComputation,
} from "@/lib/rent";
import type { BoardSet, BoardSpaceRow, HoldingWithSpace, SpaceKind } from "@/lib/types";

/**
 * P4T-T01: rent, against the real seeded board (§6.8, §9 rule 12).
 *
 * The board fixture is read out of the migration that seeds it, not retyped:
 * the test then fails if a price or a rent drifts from the data the app will
 * actually run on. Every space of both sets is walked, so a wrong rule — the
 * wrong column for a house count, a railroad counted from the wrong holdings, a
 * utility ignoring the dice — cannot pass by being untested.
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

/**
 * A game's holdings as §7 creates them: one row for every ownable space,
 * unowned until bought. The rent rules ask "does the owner hold every street in
 * the group", so the holdings they are given have to be the whole game's, not
 * just the spaces a test happens to mention.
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

function rentOf(
  space: BoardSpaceRow,
  holdings: HoldingWithSpace[],
  diceTotal?: number | null,
): Extract<RentComputation, { allowed: true }> {
  const result = computeRent({ space, holdings, diceTotal });

  expect(result.allowed, `${space.board_set} ${space.name}`).toBe(true);
  if (!result.allowed) throw new Error(result.message);

  return result;
}

function refusedMessage(result: RentComputation): string {
  expect(result.allowed).toBe(false);
  if (result.allowed) throw new Error("expected a refusal");
  return result.message;
}

const LEVELS = [
  { houses: 0, column: "rent_base" },
  { houses: 1, column: "rent_1" },
  { houses: 2, column: "rent_2" },
  { houses: 3, column: "rent_3" },
  { houses: 4, column: "rent_4" },
  { houses: 5, column: "rent_hotel" },
] as const;

describe("the seeded board (§6.7, §7)", () => {
  it("reads all 80 spaces, 22 streets in each set", () => {
    for (const set of SETS) {
      expect(BOARD[set]).toHaveLength(40);
      expect(BOARD[set].filter((space) => space.kind === "street")).toHaveLength(22);
      expect(BOARD[set].filter((space) => space.kind === "railroad")).toHaveLength(4);
      expect(BOARD[set].filter((space) => space.kind === "utility")).toHaveLength(2);
    }
  });

  it("has the four printed anchors and the UK's own names", () => {
    expect(BOARD.us[1].name).toBe("Mediterranean Avenue");
    expect(BOARD.us[1].price).toBe(6000);
    expect(BOARD.us[39].name).toBe("Boardwalk");
    expect(BOARD.us[39].price).toBe(40000);

    expect(BOARD.uk[1].name).toBe("Old Kent Road");
    expect(BOARD.uk[1].price).toBe(6000);
    expect(BOARD.uk[39].name).toBe("Mayfair");
    expect(BOARD.uk[39].price).toBe(40000);
  });

  it("is positionally identical: only the names differ (§6.7)", () => {
    for (let index = 0; index < 40; index += 1) {
      const us = BOARD.us[index];
      const uk = BOARD.uk[index];

      expect(uk.kind).toBe(us.kind);
      expect(uk.group_name).toBe(us.group_name);
      expect(uk.price).toBe(us.price);
      expect(uk.house_cost).toBe(us.house_cost);
      expect(uk.mortgage_value).toBe(us.mortgage_value);
      expect(uk.rent_base).toBe(us.rent_base);
      expect(uk.rent_1).toBe(us.rent_1);
      expect(uk.rent_2).toBe(us.rent_2);
      expect(uk.rent_3).toBe(us.rent_3);
      expect(uk.rent_4).toBe(us.rent_4);
      expect(uk.rent_hotel).toBe(us.rent_hotel);
    }
  });
});

describe("the printed rent table for every street of both sets (§6.8)", () => {
  for (const set of SETS) {
    const streets = BOARD[set].filter((space) => space.kind === "street");

    it(`${set}: every street pays its printed rent at 0–4 houses and a hotel`, () => {
      for (const space of streets) {
        for (const level of LEVELS) {
          const printed = space[level.column];
          expect(printed, `${space.name} ${level.column}`).not.toBeNull();

          const result = rentOf(
            space,
            gameHoldings(set, [{ space, owner: OWNER, houses: level.houses }]),
          );

          expect(result.rent, `${space.name} with ${level.houses}`).toBe(printed);
          expect(result.working).toEqual({
            basis: "street",
            ownedInGroup: 1,
            doubled: false,
            diceTotal: null,
          });
        }
      }
    });
  }
});

describe("a colour-group monopoly doubles the rent on unimproved lots (§6.8)", () => {
  for (const set of SETS) {
    const group = BOARD[set].filter((space) => space.group_name === "Brown");
    const [first, second] = group;

    it(`${set}: doubles an unimproved lot in a full, unmortgaged group`, () => {
      const holdings = gameHoldings(
        set,
        group.map((space) => ({ space, owner: OWNER, houses: 0 })),
      );

      for (const space of group) {
        const result = rentOf(space, holdings);

        expect(result.rent, space.name).toBe((space.rent_base ?? 0) * 2);
        expect(result.working).toEqual({
          basis: "street",
          ownedInGroup: 2,
          doubled: true,
          diceTotal: null,
        });
      }
    });

    it(`${set}: houses and a hotel pay the printed table, never doubled`, () => {
      const built = LEVELS.filter((level) => level.houses > 0);

      for (const level of built) {
        const holdings = gameHoldings(
          set,
          group.map((space) => ({
            space,
            owner: OWNER,
            houses: level.houses,
          })),
        );

        for (const space of group) {
          const printed = space[level.column];
          const result = rentOf(space, holdings);

          expect(result.rent, `${space.name} with ${level.houses}`).toBe(printed);
          expect(result.working).toEqual({
            basis: "street",
            ownedInGroup: 2,
            doubled: false,
            diceTotal: null,
          });
        }
      }
    });

    it(`${set}: a mortgaged street in the group stops the doubling`, () => {
      const holdings = gameHoldings(set, [
        { space: first, owner: OWNER },
        { space: second, owner: OWNER, mortgaged: true },
      ]);

      const result = rentOf(first, holdings);

      expect(result.rent).toBe(first.rent_base);
      expect(result.working).toEqual({
        basis: "street",
        ownedInGroup: 2,
        doubled: false,
        diceTotal: null,
      });
    });

    it(`${set}: a mortgaged space charges nothing`, () => {
      const holdings = gameHoldings(set, [
        { space: first, owner: OWNER, mortgaged: true },
        { space: second, owner: OWNER },
      ]);

      const result = rentOf(first, holdings);

      expect(result.rent).toBe(0);
      expect(result.working).toEqual({
        basis: "street",
        ownedInGroup: 2,
        doubled: false,
        diceTotal: null,
      });
    });
  }
});

describe("a railroad pays by the count the owner holds (§6.8)", () => {
  for (const set of SETS) {
    const railroads = BOARD[set].filter((space) => space.kind === "railroad");

    it(`${set}: follows one to four, and is not doubled`, () => {
      for (let count = 1; count <= 4; count += 1) {
        const space = railroads[count - 1];
        const holdings = gameHoldings(
          set,
          railroads
            .slice(0, count)
            .map((owned) => ({ space: owned, owner: OWNER })),
        );
        const result = rentOf(space, holdings);

        expect(result.rent, `${space.name} with ${count} held`).toBe(
          RAILROAD_RENTS[count],
        );
        expect(result.working).toEqual({
          basis: "railroad",
          ownedInGroup: count,
          doubled: false,
          diceTotal: null,
        });
      }
    });

    it(`${set}: a mortgaged railroad charges nothing`, () => {
      const space = railroads[0];
      const result = rentOf(
        space,
        gameHoldings(set, [{ space, owner: OWNER, mortgaged: true }]),
      );

      expect(result.rent).toBe(0);
      expect(result.working.ownedInGroup).toBe(1);
    });
  }
});

describe("a utility pays by the dice total (§6.8)", () => {
  for (const set of SETS) {
    const utilities = BOARD[set].filter((space) => space.kind === "utility");

    it(`${set}: four times the dice for one, ten times for both`, () => {
      const first = utilities[0];
      const second = utilities[1];

      const single = rentOf(
        first,
        gameHoldings(set, [{ space: first, owner: OWNER }]),
        7,
      );
      expect(single.rent).toBe(7 * 4 * 100);
      expect(single.working).toEqual({
        basis: "utility",
        ownedInGroup: 1,
        doubled: false,
        diceTotal: 7,
      });

      for (const space of utilities) {
        const both = rentOf(
          space,
          gameHoldings(set, [
            { space: first, owner: OWNER },
            { space: second, owner: OWNER },
          ]),
          7,
        );
        expect(both.rent).toBe(7 * 10 * 100);
        expect(both.working).toEqual({
          basis: "utility",
          ownedInGroup: 2,
          doubled: false,
          diceTotal: 7,
        });
      }
    });

    it(`${set}: follows every legal dice total`, () => {
      const space = utilities[0];

      for (let dice = 2; dice <= 12; dice += 1) {
        expect(
          rentOf(space, gameHoldings(set, [{ space, owner: OWNER }]), dice).rent,
        ).toBe(dice * 4 * 100);
      }
    });

    it(`${set}: a mortgaged utility charges nothing`, () => {
      const space = utilities[0];
      const result = rentOf(
        space,
        gameHoldings(set, [{ space, owner: OWNER, mortgaged: true }]),
        7,
      );

      expect(result.rent).toBe(0);
    });

    it(`${set}: refuses a dice total the unit cannot use`, () => {
      const space = utilities[0];

      for (const dice of [0, 1, 13, 7.5, Number.NaN, null, undefined]) {
        const result = computeRent({
          space,
          holdings: gameHoldings(set, [{ space, owner: OWNER }]),
          diceTotal: dice,
        });

        expect(result.allowed, `dice ${String(dice)}`).toBe(false);
        if (!result.allowed) {
          expect(result.code).toBe("validation");
        }
      }
    });
  }

  it("accepts exactly two to twelve", () => {
    expect(isValidDiceTotal(2)).toBe(true);
    expect(isValidDiceTotal(12)).toBe(true);
    expect(isValidDiceTotal(1)).toBe(false);
    expect(isValidDiceTotal(13)).toBe(false);
    expect(isValidDiceTotal(7.5)).toBe(false);
    expect(isValidDiceTotal("7")).toBe(false);
  });
});

describe("rent that cannot be charged", () => {
  it("refuses a space nobody can own", () => {
    const go = BOARD.us[0];

    expect(refusedMessage(computeRent({ space: go, holdings: [] }))).toContain(
      "does not charge rent",
    );
  });

  it("refuses an unowned space", () => {
    const street = BOARD.us[1];

    expect(
      refusedMessage(
        computeRent({ space: street, holdings: gameHoldings("us") }),
      ),
    ).toContain("Nobody owns");
  });

  it("treats a house count outside 0–5 as a board error, not a rule refusal", () => {
    const street = BOARD.us[1];
    const result = computeRent({
      space: street,
      holdings: gameHoldings("us", [
        { space: street, owner: OWNER, houses: 6 },
      ]),
    });

    expect(result.allowed).toBe(false);
    if (!result.allowed) {
      expect(result.code).toBe("server_error");
    }
  });
});
