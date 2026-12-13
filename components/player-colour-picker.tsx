"use client";

import { cn } from "@/lib/utils";

/**
 * §13's eight player colours (§6.3), by the name of the token that defines them.
 *
 * Only the token **names** are written here — the values live in `globals.css`,
 * which is the one place a hex colour may appear. The swatches are painted with
 * the Tailwind classes those tokens generate, so nothing reads or repeats a hex
 * value to show them.
 *
 * The value itself is only needed when the setup screen sends the chosen colour
 * to the API, which §7 and §8 require as a hex string, so `colourValue` reads it
 * out of the stylesheet at that moment. One definition, and no literal in a
 * component.
 */
export const PLAYER_COLOUR_TOKENS = [
  "--player-red",
  "--player-orange",
  "--player-yellow",
  "--player-green",
  "--player-teal",
  "--player-blue",
  "--player-violet",
  "--player-pink",
] as const;

export type PlayerColourToken = (typeof PLAYER_COLOUR_TOKENS)[number];

/** The Tailwind class each token generates, so a swatch needs no inline colour. */
const SWATCH: Record<PlayerColourToken, string> = {
  "--player-red": "bg-player-red",
  "--player-orange": "bg-player-orange",
  "--player-yellow": "bg-player-yellow",
  "--player-green": "bg-player-green",
  "--player-teal": "bg-player-teal",
  "--player-blue": "bg-player-blue",
  "--player-violet": "bg-player-violet",
  "--player-pink": "bg-player-pink",
};

/** "Red" for `--player-red`: what the swatch is called out loud. */
function colourLabel(token: PlayerColourToken): string {
  const name = token.replace("--player-", "");
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/**
 * The hex value a token resolves to, as the browser resolved it — or null when
 * the stylesheet has not loaded or the token is missing.
 *
 * Only ever called from an event handler, after a colour has been chosen: the
 * server has no stylesheet, so nothing reads this while rendering.
 */
export function colourValue(token: PlayerColourToken): string | null {
  if (typeof window === "undefined") return null;

  const value = window
    .getComputedStyle(document.documentElement)
    .getPropertyValue(token)
    .trim();

  return value === "" ? null : value;
}

type PlayerColourPickerProps = {
  /** The chosen token, or null before anything is chosen. */
  value: PlayerColourToken | null;
  onChange: (token: PlayerColourToken) => void;
  /** Disabled while the form is submitting, so a colour cannot change mid-flight. */
  disabled?: boolean;
};

/**
 * §6.3's colour, chosen from §13's eight. A radio group rather than a row of
 * buttons: one choice out of eight is what a radio group is, and it is reachable
 * and announced as one.
 *
 * Each swatch carries its colour name in text beside it, because a colour is not
 * a name (§13: meaning is never carried by colour alone) — a banker who cannot
 * separate violet from blue can still read which is which.
 */
export function PlayerColourPicker({ value, onChange, disabled = false }: PlayerColourPickerProps) {
  return (
    <fieldset className="flex flex-col gap-2" disabled={disabled}>
      <legend className="text-xs text-text-dim">Colour</legend>
      <div className="flex flex-wrap gap-2">
        {PLAYER_COLOUR_TOKENS.map((token) => {
          const chosen = token === value;

          return (
            <label
              key={token}
              className={cn(
                "flex min-h-11 cursor-pointer items-center gap-2 rounded-key border px-2 py-1",
                "focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-lcd-digit",
                chosen ? "border-lcd-digit" : "border-unit-edge"
              )}
            >
              <input
                type="radio"
                name="player-colour"
                value={token}
                checked={chosen}
                onChange={() => onChange(token)}
                className="sr-only"
              />
              <span
                aria-hidden="true"
                className={cn("size-5 shrink-0 rounded-key border border-unit-edge", SWATCH[token])}
              />
              <span className={cn("text-sm", chosen ? "text-text" : "text-text-dim")}>
                {colourLabel(token)}
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}
