"use client";

import { cn } from "@/lib/utils";

/**
 * §6.3's eight tokens, in the order the document lists them. The value is the
 * document's own wording, because §7 stores it: `token text not null`, "one of
 * the eight classic tokens", unique inside a game.
 */
export const PLAYER_TOKENS = [
  "top hat",
  "thimble",
  "boot",
  "battleship",
  "racecar",
  "dog",
  "cat",
  "wheelbarrow",
] as const;

export type PlayerToken = (typeof PLAYER_TOKENS)[number];

function tokenLabel(token: PlayerToken): string {
  return token.charAt(0).toUpperCase() + token.slice(1);
}

type TokenPickerProps = {
  value: PlayerToken | null;
  onChange: (token: PlayerToken) => void;
  /** Tokens already at this table. §7 makes `(game_id, token)` unique. */
  taken?: readonly string[];
  disabled?: boolean;
};

/**
 * The token a player takes around the table.
 *
 * A token already in this game is offered but disabled, with its reason on the
 * label rather than hidden: §7 makes `(game_id, token)` unique, so choosing it
 * would be a guaranteed `409`, and a banker looking for the boot should be told
 * the boot is taken rather than find it missing.
 */
export function TokenPicker({ value, onChange, taken = [], disabled = false }: TokenPickerProps) {
  return (
    <fieldset className="flex flex-col gap-2" disabled={disabled}>
      <legend className="text-xs text-text-dim">Token</legend>
      <div className="flex flex-wrap gap-2">
        {PLAYER_TOKENS.map((token) => {
          const isTaken = taken.includes(token);
          const chosen = token === value;

          return (
            <label
              key={token}
              className={cn(
                "flex min-h-11 items-center gap-2 rounded-key border px-3 py-1",
                "focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-lcd-digit",
                // A taken token is inert, not invisible: the darker surface
                // marks it while its name and "taken" stay at the dim token's
                // 6.09:1 instead of the 2.79:1 that 60 % opacity produced.
                isTaken ? "cursor-not-allowed bg-unit-body" : "cursor-pointer",
                chosen ? "border-lcd-digit" : "border-unit-edge"
              )}
            >
              <input
                type="radio"
                name="player-token"
                value={token}
                checked={chosen}
                disabled={isTaken}
                onChange={() => onChange(token)}
                className="sr-only"
              />
              <span className={cn("text-sm", chosen ? "text-text" : "text-text-dim")}>
                {tokenLabel(token)}
              </span>
              {isTaken ? <span className="text-xs text-text-dim">taken</span> : null}
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}
