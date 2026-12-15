"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Panel } from "@/components/ui/panel";
import { formatMoney } from "@/lib/money";
import type { GameStatus, PlayerCard, TransactionRow, TxnKind } from "@/lib/types";

type UndoButtonProps = {
  /** The game's ledger, newest first: the first row is the movement Undo targets (§6.6). */
  transactions: TransactionRow[];
  players: PlayerCard[];
  gameStatus: GameStatus;
  /** The game's currency symbol, read from the game row (§7). */
  currencySymbol: string;
  /** A reverse is in flight: every control is disabled and says so. */
  busy: boolean;
  /** The server's refusal, shown exactly as it arrived (§8). */
  failure: string | null;
  /** What the last successful undo did, in the banker's words. */
  status: string | null;
  /**
   * Sends §8's `POST /api/transactions/[id]/reverse` for the row, with the key
   * this confirmation made. The table owns the request and the re-read.
   */
  onConfirm: (transactionId: string, idempotencyKey: string) => void;
};

const KIND_LABELS: Partial<Record<TxnKind, string>> = {
  collect: "collect",
  bankruptcy: "bankruptcy",
  rent: "rent",
};

/**
 * §2 step 16 and §6.6: **Undo** the last movement on the table.
 *
 * The target is the **first row of the game's ledger**, which the table reads
 * newest-first. A reversal is a new row that links to the original (§9 rule 6);
 * nothing is deleted, so the confirmation names what will be reversed before
 * anything is sent.
 *
 * **A reversal is not undoable.** When the last entry is itself a correction the
 * button is disabled and says "The last entry is already a correction." — the
 * same row that a second Undo would otherwise aim at.
 *
 * One press is one reverse: the idempotency key is made on the confirmation and
 * kept across a retry, so a double tap or an unclear failure cannot reverse the
 * same row twice (§9 rule 7). `lib/ledger.ts` already gives a row only one
 * reversal (`reverses_transaction_id` is unique), and the route refuses the
 * second.
 *
 * The amount, the two names and the batch's total are read from the rows; there
 * is nothing here for the banker to type.
 */
export function UndoButton({
  transactions,
  players,
  gameStatus,
  currencySymbol,
  busy,
  failure,
  status,
  onConfirm,
}: UndoButtonProps) {
  const [open, setOpen] = useState(false);
  const [idempotencyKey, setIdempotencyKey] = useState<string | null>(null);
  // A second tap that reaches here before the table's `busy` prop re-renders
  // must not send a second reverse. The guard is set synchronously and cleared
  // when the request settles.
  const submitting = useRef(false);

  useEffect(() => {
    if (!busy) submitting.current = false;
  }, [busy]);

  const last = transactions[0] ?? null;
  const blocked = undoBlockedBecause(gameStatus, last);
  const completed = idempotencyKey !== null && status !== null && !busy;
  const flowOpen = open && !completed;

  function start() {
    setOpen(true);
    setIdempotencyKey(null);
  }

  function cancel() {
    setOpen(false);
    setIdempotencyKey(null);
  }

  function confirm() {
    if (busy || submitting.current || last === null || blocked !== null) return;

    const key = idempotencyKey ?? crypto.randomUUID();
    if (idempotencyKey === null) setIdempotencyKey(key);
    submitting.current = true;

    onConfirm(last.id, key);
  }

  return (
    <Panel className="flex flex-col gap-3 p-4">
      <div className="flex flex-col gap-1">
        <h2 className="font-sans text-sm font-semibold text-text">Undo</h2>
        <span className="text-xs text-text-dim">
          The last movement can be reversed; the ledger keeps both entries.
        </span>
      </div>

      {failure !== null ? (
        <p role="alert" className="text-sm text-lcd-alert">
          {failure}
        </p>
      ) : null}

      {failure === null && status !== null ? (
        <p role="status" className="text-sm text-text">
          {status}
        </p>
      ) : null}

      {!flowOpen ? (
        <div className="flex flex-wrap items-center gap-3">
          <Button type="button" disabled={blocked !== null || busy} onClick={start}>
            Undo
          </Button>
          {blocked !== null ? (
            <span className="text-xs text-text-dim">{blocked}</span>
          ) : null}
        </div>
      ) : last === null ? null : (
        <div className="flex flex-col gap-3">
          <p className="text-sm text-text">
            {undoSentence(last, transactions, players, currencySymbol)}
          </p>
          {last.batch_id === null ? null : (
            <p className="text-xs text-text-dim">
              That was one row of a batch, so the whole batch is reversed.
            </p>
          )}

          <div className="flex flex-wrap items-center gap-3">
            <Button
              type="button"
              variant="pay-bank"
              size="key"
              disabled={busy || blocked !== null}
              onClick={confirm}
            >
              {busy ? "Undoing…" : "Undo the entry"}
            </Button>
            <Button type="button" variant="ghost" disabled={busy} onClick={cancel}>
              Cancel
            </Button>
          </div>
        </div>
      )}
    </Panel>
  );
}

/**
 * Why Undo cannot be pressed, or null when it can (§6.6, §9 rule 21).
 *
 * "Already a correction" is the row-level rule §9 rule 6 states: a reversal
 * cannot itself be reversed, and the row it corrected can only be reversed once.
 */
export function undoBlockedBecause(
  gameStatus: GameStatus,
  last: TransactionRow | null,
): string | null {
  if (gameStatus === "ended") return "This game has ended.";
  if (gameStatus === "setup") return "This game has not started yet.";
  if (last === null) return "There is nothing to undo.";
  if (last.kind === "reversal") return "The last entry is already a correction.";
  return null;
}

/** "Undo the $500.00 paid from Alice to Bob?" — the words of the row (§6.5). */
function undoSentence(
  last: TransactionRow,
  transactions: TransactionRow[],
  players: PlayerCard[],
  currencySymbol: string,
): string {
  if (last.batch_id !== null) {
    const members = transactions.filter((row) => row.batch_id === last.batch_id);
    const total = members.reduce((sum, row) => sum + row.amount, 0);
    const label = KIND_LABELS[last.kind] ?? "batch";

    return `Undo the last ${label} of ${formatMoney(total, currencySymbol)}? The whole batch is reversed.`;
  }

  const from = last.from_player_id === null ? "the bank" : nameOf(players, last.from_player_id);
  const to = last.to_player_id === null ? "the bank" : nameOf(players, last.to_player_id);

  return `Undo the ${formatMoney(last.amount, currencySymbol)} paid from ${from} to ${to}?`;
}

function nameOf(players: PlayerCard[], playerId: string): string {
  return players.find((player) => player.id === playerId)?.name ?? "another player";
}
