import type { ComponentProps } from "react"
import { Button } from "@/components/ui/button"
import { LcdDisplay } from "@/components/lcd-display"
import { cn } from "@/lib/utils"

type PlayerCardProps = Omit<ComponentProps<"button">, "children" | "onSelect"> & {
  /** The player's display name: the only thing stored about them (§9 rule 23). */
  name: string
  /** One of the eight classic tokens. Rendered as given; the setup screen chooses it. */
  token: string
  /** The player's colour, from the data (§7). Never a literal in source. */
  colour: string
  /** The balance in minor units, straight from the view (§7). */
  balance: number
  /** The currency symbol, read from the game's board set (§7). */
  currencySymbol: string
  /** §6.9: a bankrupt player is out of the game and cannot be charged. */
  bankrupt?: boolean
  /** §13: the inserted card lifts 4 px and gains a bright edge. */
  inserted?: boolean
  /** Called when the banker taps the card to insert it (§6.4). */
  onSelect?: () => void
  /**
   * §2 step 16: an optional **Bankrupt** action in a read-only card's footer.
   * Only rendered when the card is not itself a button — a button inside a
   * button is not valid HTML. The bank screen and the existing cards pass
   * nothing, so they render exactly as before.
   */
  onBankrupt?: () => void
  /** Why that action cannot be pressed (a frozen table); shown beside it. */
  bankruptDisabledReason?: string | null
}

/**
 * §6.3's card: the token, the name, the balance in the display, and the flags.
 *
 * The balance is an `LcdDisplay`, not digits with the same classes, because
 * §6.11 says every balance uses the LCD treatment and a card that drew its own
 * would be the first place that stopped being true.
 *
 * The player's colour is a left edge from the data, and it is never the only
 * thing saying who this is: the token and the name are right there beside it.
 *
 * A bankrupt card stays **focusable** and is marked `aria-disabled` rather than
 * `disabled`. A `disabled` button is removed from the tab order, which would
 * take the player's name, balance and "Out" flag away from anyone using a
 * keyboard — §6.9 wants them unchargeable, not unreadable. The click is refused
 * here instead, so the card cannot be charged either way.
 */
function PlayerCard({
  name,
  token,
  colour,
  balance,
  currencySymbol,
  bankrupt = false,
  inserted = false,
  onSelect,
  onBankrupt,
  bankruptDisabledReason = null,
  className,
  ...props
}: PlayerCardProps) {
  const shared = {
    "data-slot": "player-card",
    "data-bankrupt": bankrupt || undefined,
    "data-inserted": inserted || undefined,
    style: { borderLeftColor: colour },
    className: cn(
      // 4 px on the left is the player's colour; the rest is the unit's edge.
      // **44 units of width, not 32.** At 32 a balance as ordinary as $2,822.00
      // was wider than the display and ran out of the card; 44 holds
      // $1,000,000.00 at the compact size, so a card is never clipped. The
      // strip still scrolls sideways at 360 px, as §13 intends.
      "flex w-44 shrink-0 flex-col gap-2 rounded-panel border border-unit-edge border-l-4 bg-unit-panel p-3 text-left",
      // §13: the lift is the app's only animation, so only transform moves.
      "transition-transform outline-none select-none",
      "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-lcd-digit",
      "motion-reduce:translate-y-0 motion-reduce:transition-none",
      inserted && "-translate-y-1 border-lcd-digit",
      // §6.9's greyed-out card, without greying out its text: 60 % opacity on
      // the whole card measured the "Out" flag at 2.79:1. The darker unit-body
      // surface says "inactive" while every word on the card stays readable.
      bankrupt && "bg-unit-body",
      className
    ),
  } as const

  const content = (
    <>
      <span className="flex flex-col gap-0.5">
        {/* The token and the name each get a line. Beside each other, "wheelbarrow"
            and a name did not both fit a card and the name was the one that lost. */}
        <span className="truncate font-sans text-sm text-text-dim">{token}</span>
        <span className="truncate font-sans text-sm font-medium text-text">{name}</span>
      </span>
      <LcdDisplay
        amount={balance}
        currencySymbol={currencySymbol}
        compact
        className="px-1 py-1"
      />
      {bankrupt ? <span className="text-xs font-medium text-text-dim">Out</span> : null}
    </>
  )

  // A card with nothing to select is not a button. On the table the cards are
  // read, not pressed — the keypad is Phase 3 — and a focusable control that
  // does nothing is worse than no control at all. The card still shows
  // everything either way, and still says "Out" for a bankrupt player.
  //
  // `props` is not spread here: it is typed for a button, and a card that is
  // not one has no business carrying a button's attributes. Anything a caller
  // passes beyond the card's own fields applies when the card is interactive.
  if (onSelect === undefined) {
    return (
      <div {...shared}>
        {content}
        {onBankrupt === undefined || bankrupt ? null : (
          <div className="flex flex-col gap-1">
            <Button
              type="button"
              variant="outline"
              className="w-full"
              disabled={bankruptDisabledReason !== null}
              onClick={onBankrupt}
              aria-label={`Bankrupt ${name}`}
            >
              Bankrupt
            </Button>
            {bankruptDisabledReason === null ? null : (
              <span className="text-xs text-text-dim">{bankruptDisabledReason}</span>
            )}
          </div>
        )}
      </div>
    )
  }

  return (
    <button
      type="button"
      {...shared}
      aria-disabled={bankrupt || undefined}
      aria-pressed={inserted}
      onClick={() => {
        if (bankrupt) return
        onSelect()
      }}
      {...props}
    >
      {content}
    </button>
  )
}

export { PlayerCard }
export type { PlayerCardProps }
