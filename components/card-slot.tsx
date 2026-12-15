import type { ComponentProps } from "react"
import { PlayerCard, type PlayerCardProps } from "@/components/player-card"
import { cn } from "@/lib/utils"

/** One card's worth of player, plus the id the slot needs to know which is inserted. */
type CardSlotPlayer = Omit<PlayerCardProps, "inserted" | "onSelect" | "currencySymbol"> & {
  id: string
}

type CardSlotProps = Omit<ComponentProps<"div">, "children" | "onSelect"> & {
  players: CardSlotPlayer[]
  /** The currency symbol, read from the game's board set (§7). */
  currencySymbol: string
  /** The card currently in the slot, if any (§6.4). */
  insertedPlayerId?: string | null
  /** Called with the id of the card the banker taps. */
  onInsert?: (playerId: string) => void
}

/**
 * §13's card slot: a horizontal strip of player cards, which §6.4 uses as the
 * player picker — tap a card to insert it.
 *
 * The slot owns two things the card does not: which card is inserted, and the
 * strip's own edges, which use `--unit-edge` — the token §13 names for exactly
 * this, "the card slot's mouth".
 *
 * The strip scrolls sideways rather than wrapping, so the cards keep their size
 * at 360 px and the row stays one row. It carries vertical padding because the
 * inserted card lifts 4 px: `overflow-x: auto` clips the other axis too, and a
 * lift with nowhere to go is a lift nobody sees.
 */
function CardSlot({
  players,
  currencySymbol,
  insertedPlayerId = null,
  onInsert,
  className,
  ...props
}: CardSlotProps) {
  return (
    <div
      data-slot="card-slot"
      className={cn(
        "flex gap-3 overflow-x-auto rounded-panel border border-unit-edge bg-unit-body p-3",
        className
      )}
      {...props}
    >
      {players.length === 0 ? (
        // An empty strip is a blank state, not a design: say why it is empty.
        <p role="status" className="px-1 py-3 text-sm text-text-dim">
          Nobody is at the table yet.
        </p>
      ) : null}
      {players.map(({ id, ...player }) => (
        <PlayerCard
          key={id}
          {...player}
          currencySymbol={currencySymbol}
          inserted={id === insertedPlayerId}
          onSelect={onInsert ? () => onInsert(id) : undefined}
        />
      ))}
    </div>
  )
}

export { CardSlot }
export type { CardSlotProps, CardSlotPlayer }
