/**
 * Money, in one place (§7, §13).
 *
 * Every amount in this project is a whole number of minor units — cents or
 * pence — held as a `bigint` in the database and a plain number here. This file
 * turns one into the string the unit shows, and reads back what a banker types.
 * Nothing else in the project may: a `toFixed`, an `Intl.NumberFormat` or a
 * currency symbol written into another file is a review failure (CLAUDE.md),
 * and this is the only file allowed to know what a decimal place is.
 *
 * The symbol is a parameter and never a literal, because the two editions use
 * different ones and it is data: §7 stores `currency_symbol` on the game, set
 * from the board on insert. The one exception is `CURRENCY_SYMBOLS` below, which
 * exists for the single screen that renders before a game does.
 */

import type { BoardSet } from "@/lib/types";

/**
 * Formats minor units the way the unit's display shows them: the symbol, then
 * thousands separated, then exactly two decimal places. A negative amount
 * carries its minus sign in front of the symbol, so the sign reads first and
 * the amount follows it.
 *
 * The caller guarantees a whole number of minor units. Amounts are validated at
 * the edge that accepts them (§9: a positive integer of minor units, capped),
 * so this function does not police its input; a fractional amount here is a bug
 * upstream, not something to round away silently.
 */
export function formatMoney(amount: number, currencySymbol: string): string {
  const negative = amount < 0;
  const absolute = Math.abs(amount);
  const whole = Math.trunc(absolute / 100);
  const fraction = absolute % 100;

  const shown = `${currencySymbol}${groupThousands(whole)}.${String(fraction).padStart(2, "0")}`;

  return negative ? `-${shown}` : shown;
}

/**
 * Groups a whole number of major units in threes. Written out rather than taken
 * from `Intl.NumberFormat`, whose output depends on the runtime's locale data:
 * the unit shows one format on every machine, and §13 fixes it.
 */
function groupThousands(whole: number): string {
  return String(whole).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/**
 * The symbol each board set's money is shown in.
 *
 * This is **not** the source of truth. §7 stores `currency_symbol` on the `games`
 * row, set from `board_set` on insert, and every screen that has a game reads it
 * from the row. This map exists for the one screen that renders *before* a game
 * exists — New game, which offers the choice — because there is no row to read
 * yet. Two places, deliberately: if a third board set is ever added, both this
 * map and §7's insert path need it.
 */
export const CURRENCY_SYMBOLS: Record<BoardSet, string> = {
  us: "$",
  uk: "£",
};

/**
 * Reads what a banker typed into minor units, or null when it is not a whole
 * amount of money.
 *
 * Accepts what a person types for money: an optional currency symbol, thousands
 * separators in the right places, at most two decimal places, an optional
 * leading minus. Refuses everything else — three decimal places, letters, a
 * stray comma, a lone sign — by returning null, so a field can say so rather
 * than send a number nobody typed. A negative is a whole amount of money and is
 * parsed here; whether one makes sense is the screen's business, not this
 * function's.
 *
 * **This is convenience, not authority.** §9 says an amount from the client is
 * never trusted, so the route validates the same amount again — including the
 * positive-integer and upper-bound rules, which this function deliberately does
 * not apply — and the route's check is the one that counts. Do not remove the
 * server side as duplication.
 */
export function parseMoney(text: string): number | null {
  const trimmed = text.trim();
  const negative = trimmed.startsWith("-");

  // A symbol — or a currency code, or a stray space — may sit between the sign
  // and the digits. Nothing before the first digit is part of the amount. The
  // sign is lifted off first so that `-` and the symbol can be in either order,
  // which is what `formatMoney` writes for a negative and what a banker typing
  // it back would produce.
  const digits = (negative ? trimmed.slice(1) : trimmed).replace(/^[^\d]+/, "");
  if (digits === "") return null;

  const grouped = /^\d{1,3}(,\d{3})+(\.\d{1,2})?$/;
  const plain = /^\d+(\.\d{1,2})?$/;
  if (!grouped.test(digits) && !plain.test(digits)) return null;

  const [whole, fraction = ""] = digits.replace(/,/g, "").split(".");
  const minor = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  if (!Number.isSafeInteger(minor)) return null;

  return negative ? -minor : minor;
}
