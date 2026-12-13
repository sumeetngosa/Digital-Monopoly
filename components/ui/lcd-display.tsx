import type { ComponentProps } from "react"
import { cn } from "@/lib/utils"

/**
 * §13's display: the green panel that is the only thing on the unit that glows.
 * §6.11 says every balance uses it, so a balance that is not in one of these is
 * a bug rather than a variation.
 *
 * The digits are monospace with tabular figures and right-aligned, so a column
 * of amounts lines up digit over digit.
 *
 * The value is passed in **already formatted**. Money is formatted in exactly
 * one place, `lib/money.ts` — this primitive lays out the panel and does not
 * know what a decimal place is, which is what keeps a second formatter from
 * growing here.
 *
 * It carries the panel and the digits and nothing else. §13 gives `--lcd-dim`
 * the job of "labels inside the display", and the first screen that needs one
 * is Phase 2's: the label arrives with that screen rather than as a prop no one
 * sets yet.
 */
function LcdDisplay({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      data-slot="lcd-display"
      className={cn(
        "rounded-panel bg-lcd-bg px-4 py-3 font-mono text-2xl tabular-nums text-lcd-digit",
        "text-right",
        className
      )}
      {...props}
    />
  )
}

export { LcdDisplay }
