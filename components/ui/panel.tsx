import type { ComponentProps } from "react"
import { cn } from "@/lib/utils"

/**
 * §13's panel: the card, the table, the dialog. 8 px corners, the panel colour,
 * the unit's edge for a border.
 *
 * It exists so the 8 px rule is stated once instead of in every screen, and so
 * a screen that needs a raised surface has somewhere to reach that is not a
 * one-off `div` with three utilities on it.
 */
function Panel({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      data-slot="panel"
      className={cn("rounded-panel border border-unit-edge bg-unit-panel", className)}
      {...props}
    />
  )
}

export { Panel }
