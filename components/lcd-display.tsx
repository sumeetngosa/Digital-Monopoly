import type { ComponentProps } from "react"
import { formatMoney } from "@/lib/money"
import { cn } from "@/lib/utils"

type LcdDisplayProps = Omit<ComponentProps<"div">, "children"> & {
  /** The amount in minor units: cents or pence (§7). */
  amount: number
  /** The currency symbol, read from the game's board set (§7). Never written into source. */
  currencySymbol: string
  /**
   * What this figure is, written inside the display in `--lcd-dim` — the job
   * §13 gives that token. The bank screen needs it to tell the balance apart
   * from the amount being keyed; a screen with nothing to disambiguate passes
   * nothing and gets no label.
   */
  label?: string
}

/**
 * §13's display: the green panel that is the only thing on the unit that glows.
 * §6.11 says every balance uses it, so a balance that is not in one of these is
 * a bug rather than a variation.
 *
 * The amount arrives in minor units and is formatted here by `lib/money.ts` —
 * the one place money is formatted. The digits are monospace with tabular
 * figures and right-aligned, so a column of amounts lines up digit over digit.
 *
 * A negative amount is the one case with something to say beyond the number,
 * and it says it twice: §13 requires the minus sign *and* the word, because
 * meaning is never carried by colour alone. The word lives here rather than in
 * each screen so that every balance in the app is unambiguous by construction —
 * a screen cannot forget it.
 */
function LcdDisplay({ amount, currencySymbol, label, className, ...props }: LcdDisplayProps) {
  const negative = amount < 0

  return (
    <div
      data-slot="lcd-display"
      data-negative={negative || undefined}
      className={cn("rounded-panel bg-lcd-bg px-4 py-3 text-right", className)}
      {...props}
    >
      {label === undefined ? null : (
        <span className="block text-xs text-lcd-dim">{label}</span>
      )}
      {/*
        The monospace face belongs to the amount, not to the panel: §13 gives it
        to "balances and amounts" and gives everything else Inter, so the word
        below stays in the sans face it inherits.
      */}
      <span
        className={cn(
          "block font-mono text-2xl tabular-nums",
          negative ? "text-lcd-alert" : "text-lcd-digit"
        )}
      >
        {formatMoney(amount, currencySymbol)}
      </span>
      {negative ? (
        <span className="block text-xs text-lcd-alert">negative</span>
      ) : null}
    </div>
  )
}

export { LcdDisplay }
export type { LcdDisplayProps }
