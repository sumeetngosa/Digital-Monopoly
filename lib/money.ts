/**
 * Money, in one place (§7, §13).
 *
 * Every amount in this project is a whole number of minor units — cents or
 * pence — held as a `bigint` in the database and a plain number here. This file
 * turns one into the string the unit shows. Nothing else in the project may: a
 * `toFixed`, an `Intl.NumberFormat` or a currency symbol written into another
 * file is a review failure (CLAUDE.md), and this is the only file that is
 * allowed to know what a decimal place is.
 *
 * Formatting only. Parsing what a banker keys in arrives with Phase 3, which
 * extends this file rather than replacing it.
 *
 * The symbol is a parameter and never a literal, because the two editions use
 * different ones and it is data: §7 stores `currency_symbol` on the game, set
 * from the board on insert. A happy consequence is that no currency symbol
 * appears anywhere in the source at all.
 */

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
