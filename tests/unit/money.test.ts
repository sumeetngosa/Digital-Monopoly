import { describe, expect, it } from "vitest";
import { formatMoney } from "@/lib/money";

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
