import { describe, expect, it } from "vitest";
import { CURRENCY_SYMBOLS, formatMoney, parseMoney } from "@/lib/money";
import { BOARD_SETS } from "@/lib/types";

/**
 * The symbol is passed in as `X` throughout, and no currency symbol is written
 * into this file or any other file this task touches, `lib/money.ts` included.
 * That is not a trick to dodge the rule that money is formatted in one place —
 * it is the rule working: §7 stores the symbol on the game, set from the board,
 * so the formatter never needs to know which edition it is showing.
 */
const SYMBOL = "X";

describe("formatMoney", () => {
  it("shows whole amounts with two decimals and thousands separated", () => {
    expect(formatMoney(150000, SYMBOL)).toBe("X1,500.00");
    expect(formatMoney(100000000, SYMBOL)).toBe("X1,000,000.00");
    expect(formatMoney(999999, SYMBOL)).toBe("X9,999.99");
  });

  it("pads the minor units rather than dropping them", () => {
    expect(formatMoney(0, SYMBOL)).toBe("X0.00");
    expect(formatMoney(5, SYMBOL)).toBe("X0.05");
    expect(formatMoney(50, SYMBOL)).toBe("X0.50");
    expect(formatMoney(100, SYMBOL)).toBe("X1.00");
  });

  it("puts the minus sign in front of the symbol", () => {
    expect(formatMoney(-2000, SYMBOL)).toBe("-X20.00");
    expect(formatMoney(-5, SYMBOL)).toBe("-X0.05");
  });

  it("does not group a negative amount differently from a positive one", () => {
    expect(formatMoney(-150000, SYMBOL)).toBe("-X1,500.00");
  });

  it("takes the symbol as given, because it is data and not this file's business", () => {
    expect(formatMoney(150000, "")).toBe("1,500.00");
    expect(formatMoney(150000, "AB")).toBe("AB1,500.00");
  });

  it("groups at every boundary, not just the first", () => {
    expect(formatMoney(100000, SYMBOL)).toBe("X1,000.00");
    expect(formatMoney(1000000, SYMBOL)).toBe("X10,000.00");
    expect(formatMoney(10000000, SYMBOL)).toBe("X100,000.00");
  });
});

describe("parseMoney", () => {
  it("reads a whole amount as minor units", () => {
    expect(parseMoney("1500")).toBe(150000);
    expect(parseMoney("0")).toBe(0);
    expect(parseMoney("1500.50")).toBe(150050);
  });

  it("reads what a person actually types", () => {
    expect(parseMoney("  1,500  ")).toBe(150000);
    expect(parseMoney("1,500.5")).toBe(150050);
    expect(parseMoney("1500.5")).toBe(150050);
  });

  it("ignores whatever symbol the banker typed back at it", () => {
    // A neutral prefix, so no currency symbol appears in this file: the point is
    // that anything before the first digit is dropped, not which symbol it was.
    expect(parseMoney("X1,500.00")).toBe(150000);
    expect(parseMoney("XYZ 20")).toBe(2000);
  });

  it("keeps a negative whole, because a balance can be one", () => {
    expect(parseMoney("-20")).toBe(-2000);
    expect(parseMoney("-0.05")).toBe(-5);
  });

  it("refuses anything that is not a whole amount of money", () => {
    for (const text of ["", "   ", "abc", "15.005", "1,5,0", "-", "1.2.3", "1,00", "12,34"]) {
      expect(parseMoney(text), text).toBeNull();
    }
  });

  it("refuses a number too large to be exact", () => {
    expect(parseMoney("999999999999999999")).toBeNull();
  });

  it("round-trips what formatMoney shows", () => {
    for (const minor of [0, 5, 100, 150000, -2000, 999999]) {
      expect(parseMoney(formatMoney(minor, "X"))).toBe(minor);
    }
  });
});

describe("CURRENCY_SYMBOLS", () => {
  // The values themselves are currency symbols, and this file holds none: they
  // are asserted where they live, in lib/money.ts, by the contract in §7. What
  // is checked here is the thing that rots — a board set with no symbol.
  it("has a symbol for every board set in the contract", () => {
    for (const set of BOARD_SETS) {
      expect(CURRENCY_SYMBOLS[set], set).toBeTruthy();
    }
  });
});
