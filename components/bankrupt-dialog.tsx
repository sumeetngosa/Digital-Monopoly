"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Panel } from "@/components/ui/panel";
import { useDialogFocus } from "@/components/use-dialog-focus";
import { formatMoney } from "@/lib/money";
import type {
  GameStatus,
  HoldingWithSpace,
  PlayerCard,
} from "@/lib/types";

type BankruptDialogProps = {
  open: boolean;
  /** Closing is the table's to do, so `busy` can keep the dialog put. */
  onOpenChange: (open: boolean) => void;
  /** The player going out, chosen from their card. Null keeps the dialog closed. */
  player: PlayerCard | null;
  /** Everyone at the table, for the creditor picker and the names. */
  players: PlayerCard[];
  /** The game's holdings: which spaces the player owns and what is on them. */
  holdings: HoldingWithSpace[];
  /** The game's currency symbol, read from the game row (§7). */
  currencySymbol: string;
  gameStatus: GameStatus;
  /** The bankruptcy POST is in flight. */
  busy: boolean;
  /** The server's refusal, shown exactly as it arrived (§8). */
  failure: string | null;
  /** Sends §8's body with the chosen creditor (null is the bank) and the key. */
  onConfirm: (creditorPlayerId: string | null, idempotencyKey: string) => void;
};

/** The creditor choice: an active player's id, or null for the bank. */
type CreditorChoice = { kind: "bank" } | { kind: "player"; playerId: string };

/**
 * §2 step 16 and §6.9: **Bankrupt** — one player going out.
 *
 * The creditor is picked from the table — another active player, or the bank —
 * and is never typed. The dialog shows **what will move before it moves**: the
 * cash (with "Alice is $120 short; Bob absorbs the debt" when the balance is
 * negative) and every space the player owns with its houses. Those facts come
 * from the game read; **nothing is computed into the request**: §8's body is
 * `{ playerId, creditorPlayerId, idempotencyKey }` and the server's RPC moves the
 * cash and the property in one transaction (§9 rule 11).
 *
 * One press is one bankruptcy: the key is made when the banker confirms and kept
 * across a retry, so a double tap or an unclear failure cannot declare twice.
 * A `409`/`422` shows the server's own sentence; the table re-reads on success,
 * which is what greys the card and puts the batch in the ledger.
 */
export function BankruptDialog({
  open,
  onOpenChange,
  player,
  players,
  holdings,
  currencySymbol,
  gameStatus,
  busy,
  failure,
  onConfirm,
}: BankruptDialogProps) {
  const [choice, setChoice] = useState<CreditorChoice | null>(null);
  const [idempotencyKey, setIdempotencyKey] = useState<string | null>(null);
  // A tap that reaches here before the table's `busy` prop re-renders must not
  // declare a second bankruptcy.
  const submitting = useRef(false);
  // §13: focus enters the dialog, Tab stays inside it, and closing returns focus
  // to the card's Bankrupt button.
  const panelRef = useDialogFocus(open);

  useEffect(() => {
    if (!busy) submitting.current = false;
  }, [busy]);

  if (!open || player === null) return null;

  const ended = gameStatus === "ended";
  const out = player.status === "bankrupt";
  const creditors = players.filter(
    (candidate) => candidate.id !== player.id && candidate.status === "active",
  );
  const spaces = holdings.filter((holding) => holding.owner_player_id === player.id);
  const creditorName =
    choice?.kind === "player"
      ? (players.find((candidate) => candidate.id === choice.playerId)?.name ?? "the creditor")
      : "The bank";

  function close() {
    if (busy) return;
    onOpenChange(false);
  }

  function confirm() {
    if (busy || submitting.current || ended || out || choice === null) return;

    const key = idempotencyKey ?? crypto.randomUUID();
    if (idempotencyKey === null) setIdempotencyKey(key);
    submitting.current = true;

    onConfirm(choice.kind === "bank" ? null : choice.playerId, key);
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
        aria-labelledby="bankrupt-title"
        className="flex max-h-[90dvh] w-full max-w-md flex-col gap-4 overflow-y-auto p-4 outline-none"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex flex-col gap-1">
          <h2 id="bankrupt-title" className="font-sans text-lg font-semibold text-text">
            Bankrupt {player.name}?
          </h2>
          <p className="text-sm text-text-dim">
            In one step, {player.name}&apos;s cash and every space they own move to the
            creditor. {player.name} is then out of the game.
          </p>
        </div>

        {ended ? (
          <p className="text-sm text-text">This game has ended, so nobody can go out.</p>
        ) : out ? (
          <p className="text-sm text-text">That player is already out of the game.</p>
        ) : (
          <>
            <div className="flex flex-col gap-2">
              <p className="text-sm text-text">Who takes it on?</p>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant={choice?.kind === "bank" ? "default" : "outline"}
                  aria-pressed={choice?.kind === "bank"}
                  disabled={busy}
                  onClick={() => {
                    setChoice({ kind: "bank" });
                    setIdempotencyKey(null);
                  }}
                >
                  The bank
                </Button>
                {creditors.map((creditor) => (
                  <Button
                    key={creditor.id}
                    type="button"
                    variant={
                      choice?.kind === "player" && choice.playerId === creditor.id
                        ? "default"
                        : "outline"
                    }
                    aria-pressed={
                      choice?.kind === "player" && choice.playerId === creditor.id
                    }
                    disabled={busy}
                    onClick={() => {
                      setChoice({ kind: "player", playerId: creditor.id });
                      setIdempotencyKey(null);
                    }}
                  >
                    {creditor.name}
                  </Button>
                ))}
              </div>
              {choice === null ? (
                <span className="text-xs text-text-dim">
                  Choose the bank or a player to take the property.
                </span>
              ) : null}
            </div>

            <div className="flex flex-col gap-1">
              <p className="text-sm text-text">What moves</p>
              <p className="text-sm text-text-dim">
                {cashSentence(player, creditorName, choice, currencySymbol)}
              </p>
              {spaces.length === 0 ? (
                <p className="text-sm text-text-dim">
                  {player.name} owns no spaces.
                </p>
              ) : (
                <ul className="flex flex-col gap-1 text-sm text-text-dim">
                  {spaces.map((holding) => (
                    <li key={holding.id}>
                      {holding.space.name} — {housesLabel(holding.houses)}
                      {holding.mortgaged ? ", mortgaged" : ""}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </>
        )}

        {failure !== null ? (
          <p role="alert" className="text-sm text-lcd-alert">
            {failure}
          </p>
        ) : null}

        <div className="flex flex-col gap-2 sm:flex-row-reverse">
          {ended || out ? null : (
            <Button
              type="button"
              variant="pay-bank"
              size="key"
              disabled={busy || choice === null}
              onClick={confirm}
            >
              {busy ? "Bankrupting…" : "Declare bankruptcy"}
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

/**
 * What happens to the cash (§2 step 16): it moves to the creditor, and a
 * negative balance becomes a debt the creditor absorbs rather than a payment.
 * The words are the table's; the arithmetic that writes the row is the RPC's.
 */
function cashSentence(
  player: PlayerCard,
  creditorName: string,
  choice: CreditorChoice | null,
  currencySymbol: string,
): string {
  if (choice === null) {
    return `The cash goes to the creditor once one is chosen.`;
  }

  const to = choice.kind === "bank" ? "the bank" : creditorName;

  if (player.balance > 0) {
    return `${player.name} pays ${to} ${formatMoney(player.balance, currencySymbol)}.`;
  }

  if (player.balance < 0) {
    return `${player.name} is ${formatMoney(
      Math.abs(player.balance),
      currencySymbol,
    )} short; ${to} absorbs the debt.`;
  }

  return `${player.name} has no cash left to move.`;
}

/** Houses on a space, said the way the table says it (§6.7). */
function housesLabel(houses: number): string {
  if (houses === 5) return "a hotel";
  if (houses === 0) return "no houses";
  return houses === 1 ? "1 house" : `${houses} houses`;
}
