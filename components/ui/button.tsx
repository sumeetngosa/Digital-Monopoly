import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "cn"
import { Slot } from "radix-ui"

/**
 * §13's buttons, which are the unit's keys: 56 px tall, the label in the button
 * and the amount on the display, 4 px corners, full-width on a phone.
 *
 * Every size clears §13's 44 px tap target, so there is deliberately no small
 * size to reach for. The three pay variants are the unit's three keys and exist
 * so the keypad of §6.4 cannot invent its own colours.
 *
 * Label colours are not uniform across the three keys, and that is the contrast
 * rule rather than an accident. §13 requires 4.5:1 text, and no single token
 * clears it on all three keys (measured: PAY IN — unit-body 4.99, text 3.06;
 * PAY BANK — text 4.87, unit-body 3.13; PAY ANOTHER PLAYER — unit-body 6.03,
 * text 2.53). Each variant therefore carries the label colour that passes on
 * its own background.
 *
 * For the same reason a coloured key does not change its background on hover:
 * an alpha-blended background darkens PAY IN enough to drop its label to 4.29:1.
 * The hover state is the edge instead — `border-current` draws it in the label's
 * own colour, which is already the token measured to pass here.
 *
 * **A disabled key is not the same key at 50 % opacity.** Measured on the bank
 * screen, that treatment took PAY IN to 1.54:1, PAY BANK to 3.51:1 and PAY
 * ANOTHER PLAYER to 1.64:1 — unreadable, which §13's "disabled states stay
 * readable" does not allow. A disabled key takes the unit's panel and
 * `--text-dim` instead (5.12:1), so it reads as inert without vanishing.
 *
 * Each key's meaning is its words — PAY IN, PAY BANK, PAY ANOTHER PLAYER. §13
 * forbids carrying meaning in colour alone, so the label is not decoration: a
 * key that dropped its text for a bare colour or an icon would be unreadable to
 * anyone who cannot separate the three by hue.
 */
const buttonVariants = cva(
  "group/button inline-flex shrink-0 items-center justify-center gap-2 rounded-key border border-transparent bg-clip-padding font-medium whitespace-nowrap transition-colors outline-none select-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-lcd-digit active:not-aria-[haspopup]:translate-y-px disabled:pointer-events-none disabled:cursor-not-allowed disabled:border-unit-edge disabled:bg-unit-panel disabled:text-text-dim [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-5",
  {
    variants: {
      variant: {
        // The unit's three keys. --lcd-alert is a refusal, not a fourth key.
        "pay-in": "bg-pay-in text-unit-body hover:border-current",
        "pay-bank": "bg-pay-bank text-text hover:border-current",
        "pay-player": "bg-pay-player text-unit-body hover:border-current",
        destructive: "bg-lcd-alert text-unit-body hover:border-current",
        // Everything that is not a key: the panel it sits on, or its edge.
        default: "border-unit-edge bg-unit-panel text-text hover:bg-unit-edge",
        outline: "border-unit-edge bg-transparent text-text hover:bg-unit-panel",
        ghost: "text-text hover:bg-unit-panel",
      },
      size: {
        // The unit's own button: 56 px, full width on a phone (§13).
        key: "h-14 w-full px-4 text-base sm:w-auto",
        default: "h-11 px-4 text-sm",
        // 44 px square, the §13 tap target, for a header control.
        icon: "size-11",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

function Button({
  className,
  variant = "default",
  size = "default",
  asChild = false,
  ...props
}: React.ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean
  }) {
  const Comp = asChild ? Slot.Root : "button"

  return (
    <Comp
      data-slot="button"
      data-variant={variant}
      data-size={size}
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  )
}

export { Button, buttonVariants }
