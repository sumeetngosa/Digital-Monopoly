import Link from "next/link";
import { Button } from "@/components/ui/button";

/**
 * P6P-T02: the heading for a screen's **loading and failure** states.
 *
 * A screen that is failing is still that screen. Before this, the early returns
 * drew a bare error panel with no title and, on the game screens, no way back —
 * §6.11's "every screen has a way back to the table" stopped being true exactly
 * when the screen was least useful. The ready states keep their own richer
 * heading (the game's name, board and player count); this is the one they all
 * share while there is nothing to name yet.
 */
export function ScreenHeading({
  title,
  backHref,
  backLabel,
}: {
  title: string;
  /** Where the way back goes. Games itself is the root and has none. */
  backHref?: string;
  backLabel?: string;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h1 className="truncate font-sans text-xl font-semibold text-text">{title}</h1>
      {backHref === undefined || backLabel === undefined ? null : (
        <Button asChild variant="ghost">
          <Link href={backHref}>{backLabel}</Link>
        </Button>
      )}
    </div>
  );
}
