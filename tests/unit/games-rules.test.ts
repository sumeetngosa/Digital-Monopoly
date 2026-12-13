import { describe, expect, it } from "vitest";

import {
  GAME_MESSAGES,
  PLAYER_NAME_MAX_LENGTH,
  PLAYER_TOKEN_MAX_LENGTH,
  GAME_NAME_MAX_LENGTH,
  boardSetFromPath,
  checkStatusChange,
  isBoardSet,
  isGameStatus,
  isOwnableSpace,
  isRecord,
  isUuid,
  isValidColour,
  isValidSortOrder,
  isValidStartingBalance,
  isValidToken,
  normalisePlayerName,
  normaliseGameName,
  unexpectedFailure,
} from "@/lib/games";

/**
 * P2T-T01: the rules in `lib/games.ts`, which the screens apply as well as the
 * routes — a name checked before a button enables is the same rule the route
 * enforces, so it is tested once, here.
 */

describe("a game's name (§7)", () => {
  it("accepts a name of one character and one of sixty", () => {
    expect(normaliseGameName("A")).toBe("A");
    expect(normaliseGameName("x".repeat(GAME_NAME_MAX_LENGTH))).toBe(
      "x".repeat(GAME_NAME_MAX_LENGTH),
    );
  });

  it("trims before it measures, so spaces are not a name", () => {
    expect(normaliseGameName("  Christmas 2026  ")).toBe("Christmas 2026");
    expect(normaliseGameName("   ")).toBeNull();
    expect(normaliseGameName("")).toBeNull();
  });

  it("refuses one character too many, either side of the trim", () => {
    expect(normaliseGameName("x".repeat(GAME_NAME_MAX_LENGTH + 1))).toBeNull();
    expect(normaliseGameName(` ${"x".repeat(GAME_NAME_MAX_LENGTH + 1)} `)).toBeNull();
  });

  it("refuses anything that is not a string", () => {
    for (const value of [null, undefined, 42, {}, [], true]) {
      expect(normaliseGameName(value)).toBeNull();
    }
  });
});

describe("the board set (§7)", () => {
  it("is us or uk and nothing else", () => {
    expect(isBoardSet("us")).toBe(true);
    expect(isBoardSet("uk")).toBe(true);
    expect(isBoardSet("nz")).toBe(false);
    expect(isBoardSet("US")).toBe(false);
    expect(isBoardSet(null)).toBe(false);
  });

  it("comes from the path only as one of the two", () => {
    expect(boardSetFromPath("us")).toBe("us");
    expect(boardSetFromPath("uk")).toBe("uk");
    expect(boardSetFromPath("eu")).toBeNull();
    expect(boardSetFromPath(undefined)).toBeNull();
  });
});

describe("a game's status (§6.2, §6.9, §9 rule 21)", () => {
  it("starts a game that is in setup", () => {
    expect(checkStatusChange("setup", "active")).toEqual({ allowed: true });
  });

  it("ends a game that is active", () => {
    expect(checkStatusChange("active", "ended")).toEqual({ allowed: true });
  });

  it("refuses to start one that has already started, in the table's words", () => {
    const change = checkStatusChange("active", "active");

    expect(change.allowed).toBe(false);
    expect(change).toMatchObject({ message: GAME_MESSAGES.statusUnchanged });
  });

  it("refuses to end one that never started", () => {
    const change = checkStatusChange("setup", "ended");

    expect(change.allowed).toBe(false);
    if (!change.allowed) {
      expect(change.message).toBe(GAME_MESSAGES.notStarted);
    }
  });

  it("freezes anything that has ended", () => {
    for (const to of ["setup", "active", "ended"] as const) {
      const change = checkStatusChange("ended", to);

      expect(change.allowed).toBe(false);
      if (!change.allowed) {
        expect(change.message).toBe(GAME_MESSAGES.gameEnded);
      }
    }
  });

  it("never goes back to setup", () => {
    const change = checkStatusChange("active", "setup");

    expect(change.allowed).toBe(false);
  });

  it("knows what a status is, from untyped input", () => {
    expect(isGameStatus("setup")).toBe(true);
    expect(isGameStatus("active")).toBe(true);
    expect(isGameStatus("ended")).toBe(true);
    expect(isGameStatus("paused")).toBe(false);
    expect(isGameStatus(undefined)).toBe(false);
  });
});

describe("the spaces that can be owned (§7)", () => {
  it("are the streets, the railroads and the utilities", () => {
    expect(isOwnableSpace("street")).toBe(true);
    expect(isOwnableSpace("railroad")).toBe(true);
    expect(isOwnableSpace("utility")).toBe(true);
  });

  it("are not the corners, the taxes or the cards", () => {
    for (const kind of ["go", "jail", "free_parking", "go_to_jail", "tax", "card"] as const) {
      expect(isOwnableSpace(kind)).toBe(false);
    }
  });
});

describe("reading untrusted input", () => {
  it("takes an object and refuses an array, null or a primitive", () => {
    expect(isRecord({ name: "x" })).toBe(true);
    expect(isRecord([])).toBe(false);
    expect(isRecord(null)).toBe(false);
    expect(isRecord("x")).toBe(false);
  });

  it("recognises a uuid before it reaches the database", () => {
    expect(isUuid("11111111-1111-1111-1111-111111111111")).toBe(true);
    expect(isUuid("AAAAAAAA-0000-0000-0000-000000000001")).toBe(true);
    expect(isUuid("not-a-uuid")).toBe(false);
    expect(isUuid("11111111-1111-1111-1111-11111111111")).toBe(false);
    expect(isUuid(null)).toBe(false);
  });
});

describe("the failure the caller did not cause", () => {
  it("is a 500 with a code of its own, never a rule refusal", () => {
    const failure = unexpectedFailure();

    expect(failure.error.code).toBe("server_error");
    expect(failure.error.message).not.toBe(GAME_MESSAGES.invalidTransition);
  });
});

describe("a player's fields (§6.3, §7)", () => {
  it("names a player between one and twenty-four characters, trimmed", () => {
    expect(normalisePlayerName("Alice")).toBe("Alice");
    expect(normalisePlayerName("  Alice  ")).toBe("Alice");
    expect(normalisePlayerName("x".repeat(PLAYER_NAME_MAX_LENGTH))).toHaveLength(
      PLAYER_NAME_MAX_LENGTH,
    );
    expect(normalisePlayerName("x".repeat(PLAYER_NAME_MAX_LENGTH + 1))).toBeNull();
    expect(normalisePlayerName("   ")).toBeNull();
    expect(normalisePlayerName(7)).toBeNull();
  });

  it("checks a token's shape and not its value, because the contract lists none", () => {
    expect(isValidToken("top hat")).toBe(true);
    expect(isValidToken("x".repeat(PLAYER_TOKEN_MAX_LENGTH))).toBe(true);
    expect(isValidToken("x".repeat(PLAYER_TOKEN_MAX_LENGTH + 1))).toBe(false);
    expect(isValidToken("   ")).toBe(false);
    expect(isValidToken(null)).toBe(false);
  });

  it("checks a colour is hex", () => {
    expect(isValidColour("#7CFC9B")).toBe(true);
    expect(isValidColour("#7cfc9b")).toBe(true);
    expect(isValidColour("7CFC9B")).toBe(false);
    expect(isValidColour("#7CFC9")).toBe(false);
    expect(isValidColour("rebeccapurple")).toBe(false);
  });

  it("seats a player between nought and seven", () => {
    expect(isValidSortOrder(0)).toBe(true);
    expect(isValidSortOrder(7)).toBe(true);
    expect(isValidSortOrder(8)).toBe(false);
    expect(isValidSortOrder(-1)).toBe(false);
    expect(isValidSortOrder(1.5)).toBe(false);
    expect(isValidSortOrder("3")).toBe(false);
  });

  it("takes a starting balance of whole minor units, from nothing up to the ceiling", () => {
    expect(isValidStartingBalance(0)).toBe(true);
    expect(isValidStartingBalance(150000)).toBe(true);
    expect(isValidStartingBalance(100000000)).toBe(true);
    expect(isValidStartingBalance(100000001)).toBe(false);
    expect(isValidStartingBalance(-1)).toBe(false);
    expect(isValidStartingBalance(1500.5)).toBe(false);
    expect(isValidStartingBalance("1500")).toBe(false);
  });
});
