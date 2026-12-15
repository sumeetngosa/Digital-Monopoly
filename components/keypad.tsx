"use client";

import { formatMoney, parseMoney } from "@/lib/money";
import { cn } from "@/lib/utils";

/** The most that can be keyed: §9 rule 9's cap, 1,000,000.00 in minor units. */
export const KEYPAD_MAX = 100000000;

const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9"] as const;

type KeypadProps = {
  /**
   * The digits keyed so far, as a banker says them: whole pounds or dollars,
   * with no decimal point. Empty when nothing has been keyed.
   */
  digits: string;
  onChange: (digits: string) => void;
  disabled?: boolean;
};

/**
 * The amount a banker keys in, as the unit's own keypad.
 *
 * **Digits only**, because the amount is always a whole number of major units:
 * keying `260` is 260.00, not 2.60. A decimal key would let a banker key an
 * amount the unit cannot show and §9 would refuse, so there is not one.
 *
 * **It cannot produce an invalid amount.** Digits are digits, so what it builds
 * is always a whole number; the cap stops it building one §9 rejects; and the
 * empty state is zero, which the screen refuses to send rather than sending it.
 *
 * The digits are not money yet — `amountFrom` hands them to `lib/money.ts`,
 * which is the one place that knows what a decimal place is. Nothing here
 * multiplies, divides or rounds.
 */
export function Keypad({ digits, onChange, disabled = false }: KeypadProps) {
  function press(digit: string) {
    // A leading zero is not part of an amount: "0" then "5" is five, not five
    // hundred, and "0" alone is the empty amount the screen refuses to send.
    const next = (digits === "" ? "" : digits) + digit;
    const trimmed = next.replace(/^0+(?=\d)/, "");

    if (amountFrom(trimmed) > KEYPAD_MAX) return;
    onChange(trimmed);
  }

  return (
    <div className="grid grid-cols-3 gap-2" role="group" aria-label="Keypad">
      {KEYS.map((key) => (
        <KeypadKey key={key} label={key} disabled={disabled} onPress={() => press(key)} />
      ))}

      <KeypadKey
        label="Clear"
        hint="Clears the amount"
        disabled={disabled || digits === ""}
        onPress={() => onChange("")}
      />
      <KeypadKey label="0" disabled={disabled} onPress={() => press("0")} />
      <KeypadKey
        label="Back"
        hint="Removes the last digit"
        disabled={disabled || digits === ""}
        onPress={() => onChange(digits.slice(0, -1))}
      />
    </div>
  );
}

function KeypadKey({
  label,
  hint,
  disabled,
  onPress,
}: {
  label: string;
  hint?: string;
  disabled: boolean;
  onPress: () => void;
}) {
  return (
    <button
      type="button"
      data-slot="keypad-key"
      disabled={disabled}
      onClick={onPress}
      // The visible word is the name. An `aria-label` here would *replace* it,
      // so a screen reader would say "Removes the last digit" while the button
      // reads "Back" — and a name that does not contain the visible label is a
      // failure of the label-in-name rule, not a helpful extra. The hint is a
      // `title` instead: a mouse convenience that changes nothing for anyone
      // reading the button.
      title={hint}
      className={cn(
        // §13: 4 px on keys, 56 px tall, and never below the 44 px tap target.
        "h-14 rounded-key border border-unit-edge bg-unit-panel font-mono text-xl text-text",
        "outline-none select-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-lcd-digit",
        // A disabled key keeps its surface and drops only its text to the dim
        // token (5.12:1) rather than the whole button to 50 % opacity, which
        // measured 4.59:1 and failed the "disabled states stay readable" rule.
        "hover:border-current disabled:pointer-events-none disabled:cursor-not-allowed disabled:bg-unit-body disabled:text-text-dim",
        label.length > 1 && "text-sm"
      )}
    >
      {label}
    </button>
  );
}

/**
 * What the keyed digits are worth, in minor units.
 *
 * The digits are a whole number of major units, so they are handed to
 * `parseMoney` — the one function that turns what a person typed into money —
 * rather than multiplied by a hundred here. Empty is zero, and the screen
 * decides that zero is not an amount worth sending (§9 rule 9 wants a positive
 * integer).
 */
export function amountFrom(digits: string): number {
  if (digits === "") return 0;
  return parseMoney(digits) ?? 0;
}

/**
 * What the display shows while an amount is being keyed: right-aligned, two
 * decimals, thousands separated — the same formatter as every other amount in
 * the app, so the unit's display never disagrees with itself.
 */
export function amountLabel(digits: string, currencySymbol: string): string {
  return formatMoney(amountFrom(digits), currencySymbol);
}
