"use client";

import { useRef, useState } from "react";
import { ApiError, callApi } from "@/components/api-client";
import { formatMoney, parseMoney } from "@/lib/money";
import { GAME_MESSAGES } from "@/lib/games";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

type StartingBalanceFieldProps = {
  playerId: string;
  /** The balance as stored, in minor units. */
  amount: number;
  /** The game's currency symbol, read from the game row (§7). */
  currencySymbol: string;
  /** §6.3: editable until the game starts, and not after. */
  disabled?: boolean;
  /** Called once the server has accepted the new balance. */
  onSaved: () => void;
};

/**
 * §2 step 4's editable starting balance.
 *
 * The amount is shown in §13's display — monospace, tabular, right-aligned, in
 * the panel — because §6.11 says every balance uses that treatment, and an
 * editable balance is still a balance.
 *
 * The parse here is **convenience**: it lets the banker see "that is not an
 * amount of money" while typing, rather than after a round trip. It is not
 * authority. §9 says an amount from the client is never trusted, so the route
 * validates the same number again — including the rules this field does not
 * apply, such as the upper bound — and the route's check is the one that counts.
 */
export function StartingBalanceField({
  playerId,
  amount,
  currencySymbol,
  disabled = false,
  onSaved,
}: StartingBalanceFieldProps) {
  const [text, setText] = useState(() => formatMoney(amount, currencySymbol));
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  // Same-tick double tap: the disabled attribute catches the next render, this
  // catches the two taps inside this one.
  const inFlight = useRef(false);

  const parsed = parseMoney(text);

  /** Why the balance cannot be saved, in the order a banker would want to hear it. */
  function blockedBecause(): string | null {
    if (disabled) return null;
    if (parsed === null) return "That is not an amount of money.";
    if (parsed < 0) return "A starting balance cannot be negative.";
    if (parsed === amount) return "That is the balance this player already has.";
    return null;
  }

  const blocked = blockedBecause();

  async function save() {
    if (inFlight.current || busy || disabled || parsed === null || blocked !== null) return;

    inFlight.current = true;
    setBusy(true);
    setFailure(null);
    try {
      await callApi(`/api/players/${playerId}`, {
        method: "PATCH",
        body: { startingBalance: parsed },
      });
      onSaved();
    } catch (error) {
      setFailure(error instanceof ApiError ? error.message : "The balance was not saved.");
      setBusy(false);
      inFlight.current = false;
    }
  }

  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex items-center gap-2">
        <input
          aria-label="Starting balance"
          value={text}
          disabled={disabled || busy}
          inputMode="decimal"
          onChange={(event) => setText(event.target.value)}
          className={cn(
            // 40 units wide: the cap is 1,000,000.00, and at 32 the figure was
            // wider than the field and clipped — a balance the banker cannot
            // read in full is a balance they cannot check.
            "min-h-11 w-40 rounded-panel bg-lcd-bg px-3 text-right font-mono text-base tabular-nums text-lcd-digit",
            "outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-lcd-digit",
            disabled && "text-text-dim"
          )}
        />
        {disabled ? null : (
          <Button
            type="button"
            variant="outline"
            disabled={blocked !== null || busy}
            onClick={() => void save()}
          >
            {busy ? "Saving…" : "Save"}
          </Button>
        )}
      </div>

      {failure !== null ? (
        <p role="alert" className="text-xs text-lcd-alert">
          {failure}
        </p>
      ) : null}

      {failure === null && blocked !== null ? (
        <p role="status" className="text-xs text-text-dim">
          {blocked}
        </p>
      ) : null}

      {failure === null && disabled ? (
        <p role="status" className="text-xs text-text-dim">
          {GAME_MESSAGES.startingBalanceOnlyInSetup}
        </p>
      ) : null}
    </div>
  );
}
