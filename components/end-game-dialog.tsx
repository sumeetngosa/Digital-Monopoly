"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Panel } from "@/components/ui/panel";
import { useDialogFocus } from "@/components/use-dialog-focus";
import type { GameStatus, PlayerCard } from "@/lib/types";

type EndGameDialogProps = {
  open: boolean;
  /** Closing is the screen's to do, so `busy` can keep the dialog put. */
  onOpenChange: (open: boolean) => void;
  /** Everyone at the table; the winner is picked from them, never typed. */
  players: PlayerCard[];
  /** An ended game can be read here but not ended again (§6.9). */
  gameStatus: GameStatus;
  /** The PATCH is in flight: every control is disabled and says so. */
  busy: boolean;
  /** The server's refusal, shown exactly as it arrived (§8). */
  failure: string | null;
  /** Sends §8's `PATCH /api/games/[id]` body for the chosen winner. */
  onConfirm: (winnerPlayerId: string) => void;
};

/**
 * §2 step 17 and §6.9: the banker ends the game and names the winner.
 *
 * **The winner is a player button, never a name or an id typed in.** A bankrupt
 * player is out and cannot win, so their button is disabled with "(out)" beside
 * it rather than being hidden — §13 forbids carrying meaning by absence or
 * colour alone.
 *
 * The dialog says what ending does before it does it: **"The table freezes; the
 * ledger stays readable."** The confirm says "End the game" (loading: "Ending…"),
 * so it is distinguishable from the table's own "End game" trigger, and a second
 * tap is stopped by `busy`.
 *
 * It is a plain modal rather than a new dependency: an overlay, a panel with
 * `role="dialog"`, Escape to close, the first player focused on open, and every
 * control reachable by keyboard. §13 tokens only.
 */
export function EndGameDialog({
  open,
  onOpenChange,
  players,
  gameStatus,
  busy,
  failure,
  onConfirm,
}: EndGameDialogProps) {
  const [winnerId, setWinnerId] = useState<string | null>(null);
  // A second tap that lands before the screen's `busy` prop re-renders must not
  // send a second PATCH. Cleared when the screen says the write is done.
  const submitting = useRef(false);

  useEffect(() => {
    if (!busy) submitting.current = false;
  }, [busy]);

  // §13: focus enters the dialog, Tab stays inside it, and closing returns focus
  // to the table's End game button. The first enabled control is picked, so a
  // first player who is out cannot leave focus behind the overlay.
  const panelRef = useDialogFocus(open);

  if (!open) return null;

  const ended = gameStatus === "ended";
  const canConfirm = !ended && !busy && winnerId !== null;

  function confirm() {
    if (busy || submitting.current || winnerId === null || ended) return;

    submitting.current = true;
    onConfirm(winnerId);
  }

  function close() {
    if (busy) return;
    onOpenChange(false);
  }

  return (
    <div
      role="presentation"
      className="fixed inset-0 z-50 flex items-center justify-center bg-unit-body/80 p-4"
      onClick={close}
      onKeyDown={(event) => {
        if (event.key === "Escape") close();
      }}
    >
      <Panel
        ref={panelRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="end-game-title"
        className="flex w-full max-w-md flex-col gap-4 p-4 outline-none"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex flex-col gap-1">
          <h2 id="end-game-title" className="font-sans text-lg font-semibold text-text">
            End the game?
          </h2>
          <p className="text-sm text-text-dim">
            Pick the winner. The table freezes; the ledger stays readable.
          </p>
        </div>

        {ended ? (
          <p className="text-sm text-text">This game has already ended.</p>
        ) : (
          <div className="flex flex-col gap-2">
            <p className="text-sm text-text">Who won?</p>
            {players.length === 0 ? (
              <p className="text-xs text-text-dim">There are no players at this table.</p>
            ) : null}
            <div className="flex flex-wrap gap-2">
              {players.map((player) => {
                const out = player.status === "bankrupt";

                return (
                  <Button
                    key={player.id}
                    type="button"
                    variant={player.id === winnerId ? "default" : "outline"}
                    aria-pressed={player.id === winnerId}
                    disabled={busy || out}
                    onClick={() => setWinnerId(player.id)}
                  >
                    {player.name}
                    {out ? " (out)" : ""}
                  </Button>
                );
              })}
            </div>
            {winnerId === null ? (
              <span className="text-xs text-text-dim">Choose the winner to end the game.</span>
            ) : null}
          </div>
        )}

        {failure !== null ? (
          <p role="alert" className="text-sm text-lcd-alert">
            {failure}
          </p>
        ) : null}

        <div className="flex flex-col gap-2 sm:flex-row-reverse">
          {ended ? null : (
            <Button
              type="button"
              variant="pay-bank"
              size="key"
              disabled={!canConfirm}
              onClick={confirm}
            >
              {busy ? "Ending…" : "End the game"}
            </Button>
          )}
          <Button type="button" variant="ghost" disabled={busy} onClick={close}>
            Cancel
          </Button>
        </div>
      </Panel>
    </div>
  );
}
