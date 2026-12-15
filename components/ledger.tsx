"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Panel } from "@/components/ui/panel";
import { type LedgerLine, type LedgerParty, ledgerLines } from "@/lib/ledger";
import { formatMoney } from "@/lib/money";
import { TXN_KINDS } from "@/lib/types";
import type { PlayerRow, TransactionRow, TxnKind } from "@/lib/types";
import { cn } from "@/lib/utils";

/** What each movement is called at the table. The words, not the enum (§6.5). */
const KIND_LABELS: Record<TxnKind, string> = {
  pay_in: "Paid in",
  pay_bank: "Paid the bank",
  pay_player: "Paid a player",
  collect: "Collect",
  rent: "Rent",
  buy_property: "Bought a property",
  build_house: "Built a house",
  sell_house: "Sold a house",
  build_hotel: "Built a hotel",
  sell_hotel: "Sold a hotel",
  mortgage: "Mortgaged",
  redeem: "Redeemed",
  bankruptcy: "Bankruptcy",
  reversal: "Reversal",
};

type LedgerProps = {
  /** Every player at the table, for the filter and for the names on a line. */
  players: PlayerRow[];
  /** The game's **full** transaction list, newest first (§6.5, §8's 50-row route is not used). */
  transactions: TransactionRow[];
  /** The game's currency symbol, read from the game row (§7). */
  currencySymbol: string;
};

/**
 * §2 step 6 and §6.5: the History screen — every movement of money, newest
 * first, filterable by player and by kind.
 *
 * **The arithmetic is `lib/ledger.ts`'s.** `ledgerLines` pairs a reversal with
 * the row it corrects and walks the ledger oldest-first to attach the running
 * balance of the player being viewed; this component filters, groups and renders
 * what it returns. It never adds up money itself.
 *
 * **A batch is one action.** A collect (and a bankruptcy) writes several rows
 * under one `batch_id`; they collapse into one group with the batch's net
 * effect, and open by default so the detail is still readable.
 *
 * **A reversal sits under its original**, and the original is struck through and
 * carries the word "Reversed" — §13 forbids leaving that to the strike alone.
 * This screen is read-only: §6.6's Undo lives on the table, not here.
 */
export function Ledger({ players, transactions, currencySymbol }: LedgerProps) {
  const [playerId, setPlayerId] = useState("");
  const [kind, setKind] = useState("");
  // Closed batches, not open ones: the screen opens with every group readable,
  // and a new batch appearing after a filter change is open too.
  const [closedBatches, setClosedBatches] = useState<Set<string>>(new Set());

  const selectedPlayer = players.find((player) => player.id === playerId) ?? null;

  // `ledgerLines` reads the rows newest-first and attaches the running balance
  // in the ledger's own oldest-first order, so filtering afterwards keeps each
  // line's balance true to the whole game rather than the visible subset.
  const lines = ledgerLines(transactions, players, {
    forPlayerId: selectedPlayer?.id,
    openingBalance: selectedPlayer?.starting_balance,
  });

  const visible = lines.filter((line) => {
    if (selectedPlayer !== null && !involvesPlayer(line, selectedPlayer.id)) {
      return false;
    }

    if (kind !== "" && line.kind !== kind) {
      return false;
    }

    return true;
  });

  const { ordered, reversed } = orderWithReversals(visible);
  const groups = groupByBatch(ordered);
  const filtersActive = playerId !== "" || kind !== "";

  function clearFilters() {
    setPlayerId("");
    setKind("");
  }

  function toggleBatch(batchId: string) {
    setClosedBatches((closed) => {
      const next = new Set(closed);
      if (next.has(batchId)) next.delete(batchId);
      else next.add(batchId);
      return next;
    });
  }

  return (
    <div className="flex flex-col gap-4">
      <Panel className="flex flex-col gap-4 p-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="flex flex-col gap-1">
            <label htmlFor="history-player" className="text-xs text-text-dim">
              Player
            </label>
            <select
              id="history-player"
              value={playerId}
              onChange={(event) => setPlayerId(event.target.value)}
              className="h-11 rounded-key border border-unit-edge bg-unit-panel px-3 text-sm text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-lcd-digit"
            >
              <option value="">All players</option>
              {players.map((player) => (
                <option key={player.id} value={player.id}>
                  {player.name}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor="history-kind" className="text-xs text-text-dim">
              Kind
            </label>
            <select
              id="history-kind"
              value={kind}
              onChange={(event) => setKind(event.target.value)}
              className="h-11 rounded-key border border-unit-edge bg-unit-panel px-3 text-sm text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-lcd-digit"
            >
              <option value="">All kinds</option>
              {TXN_KINDS.map((value) => (
                <option key={value} value={value}>
                  {KIND_LABELS[value]}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <span className="text-xs text-text-dim">
            {visible.length} of {transactions.length} movements
          </span>
          {filtersActive ? (
            <Button type="button" variant="ghost" onClick={clearFilters}>
              Clear filters
            </Button>
          ) : null}
        </div>
      </Panel>

      {transactions.length === 0 ? (
        <Panel className="p-6 text-sm text-text-dim">No money has moved yet.</Panel>
      ) : visible.length === 0 ? (
        <Panel className="flex flex-col items-start gap-3 p-6">
          <p className="text-sm text-text-dim">No movements match those filters.</p>
          <Button type="button" variant="outline" onClick={clearFilters}>
            Clear filters
          </Button>
        </Panel>
      ) : (
        <ol className="flex flex-col gap-3">
          {groups.map((group) =>
            group.type === "single" ? (
              <li key={group.line.id}>
                <Panel className="px-4 py-1">
                  <LineRow
                    line={group.line}
                    reversed={reversed.has(group.line.id)}
                    currencySymbol={currencySymbol}
                    showRunningBalance={selectedPlayer !== null}
                  />
                </Panel>
              </li>
            ) : (
              <li key={group.batchId}>
                <BatchGroup
                  batchId={group.batchId}
                  lines={group.lines}
                  kind={group.kind}
                  net={batchNet(
                    group.lines,
                    selectedPlayer?.id ?? null,
                  )}
                  reversed={reversed}
                  open={!closedBatches.has(group.batchId)}
                  onToggle={() => toggleBatch(group.batchId)}
                  currencySymbol={currencySymbol}
                  showRunningBalance={selectedPlayer !== null}
                />
              </li>
            ),
          )}
        </ol>
      )}
    </div>
  );
}

/** One movement: what, who paid whom, how much, when, and the viewed balance. */
function LineRow({
  line,
  reversed,
  currencySymbol,
  showRunningBalance,
}: {
  line: LedgerLine;
  /** True when a later reversal corrects this row (§6.6). */
  reversed: boolean;
  currencySymbol: string;
  showRunningBalance: boolean;
}) {
  return (
    <div className="flex flex-col gap-1 py-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="flex flex-wrap items-center gap-2 text-sm text-text">
          <span className={cn(reversed && "text-text-dim line-through")}>
            {KIND_LABELS[line.kind]}
          </span>
          {reversed ? (
            <span className="rounded-key border border-unit-edge px-2 py-0.5 text-xs text-lcd-alert">
              Reversed
            </span>
          ) : null}
        </span>
        <span
          className={cn(
            "rounded-key bg-lcd-bg px-2 py-1 font-mono text-sm tabular-nums text-lcd-digit",
            reversed && "text-lcd-dim line-through",
          )}
        >
          {formatMoney(line.amount, currencySymbol)}
        </span>
      </div>

      <span
        className={cn(
          "text-sm text-text",
          reversed && "text-text-dim line-through",
        )}
      >
        {partyName(line.from)} paid {partyName(line.to)}
      </span>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-text-dim">
        <span>{formatWhen(line.at)}</span>
        {line.memo === null ? null : <span>{line.memo}</span>}
        {showRunningBalance && line.runningBalance !== null ? (
          <span className="rounded-key bg-lcd-bg px-2 py-0.5 font-mono tabular-nums text-lcd-dim">
            Balance {formatMoney(line.runningBalance, currencySymbol)}
          </span>
        ) : null}
      </div>
    </div>
  );
}

/** One batch — a collect or a bankruptcy — with its net effect (§6.5). */
function BatchGroup({
  batchId,
  lines,
  kind,
  net,
  reversed,
  open,
  onToggle,
  currencySymbol,
  showRunningBalance,
}: {
  batchId: string;
  lines: LedgerLine[];
  kind: TxnKind;
  /** The batch's net effect: the whole moved, or this player's share of it. */
  net: number;
  reversed: Set<string>;
  open: boolean;
  onToggle: () => void;
  currencySymbol: string;
  showRunningBalance: boolean;
}) {
  const panelId = `batch-${batchId}`;

  return (
    <Panel className="flex flex-col">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        aria-controls={panelId}
        className="flex flex-wrap items-center justify-between gap-2 rounded-panel px-4 py-3 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-lcd-digit"
      >
        <span className="flex flex-col gap-0.5">
          <span className="text-sm font-medium text-text">{KIND_LABELS[kind]}</span>
          <span className="text-xs text-text-dim">
            {lines.length === 1 ? "1 movement" : `${lines.length} movements`}
            {" · "}
            {open ? "Hide" : "Show"}
          </span>
        </span>
        <span className="rounded-key bg-lcd-bg px-2 py-1 font-mono text-sm tabular-nums text-lcd-digit">
          Net {formatMoney(net, currencySymbol)}
        </span>
      </button>

      <div
        id={panelId}
        hidden={!open}
        className="flex flex-col divide-y divide-unit-edge border-t border-unit-edge px-4"
      >
        {lines.map((line) => (
          <LineRow
            key={line.id}
            line={line}
            reversed={reversed.has(line.id)}
            currencySymbol={currencySymbol}
            showRunningBalance={showRunningBalance}
          />
        ))}
      </div>
    </Panel>
  );
}

/** Whether a line has this player on either end. */
function involvesPlayer(line: LedgerLine, playerId: string): boolean {
  return partyPlayerId(line.from) === playerId || partyPlayerId(line.to) === playerId;
}

function partyPlayerId(party: LedgerParty): string | null {
  return "playerId" in party ? party.playerId : null;
}

/** §6.5: the bank is the other end of a line it paid or was paid by. */
function partyName(party: LedgerParty): string {
  return "playerId" in party ? party.name : "The bank";
}

/**
 * Puts each reversal directly under the row it corrects, and reports which rows
 * are struck through (§6.6).
 *
 * **The pairing is `lib/ledger.ts`'s**: `reversedByTransactionId` is the line
 * that says an original was corrected, and `reversesTransactionId` is the
 * reversal's own pointer back. Nothing here re-decides whether two rows are a
 * pair — it only reorders the rows the rule already paired.
 *
 * The rows arrive newest-first, so a reversal is naturally above its original.
 * A reversal whose original is hidden by a filter still stands where it is, and
 * its original is not on screen to be struck.
 */
function orderWithReversals(lines: LedgerLine[]): {
  ordered: LedgerLine[];
  reversed: Set<string>;
} {
  const byId = new Map(lines.map((line) => [line.id, line]));
  const reversalFor = new Map<string, LedgerLine>();

  for (const line of lines) {
    if (line.reversesTransactionId !== null) {
      reversalFor.set(line.reversesTransactionId, line);
    }
  }

  const placed = new Set<string>();
  const ordered: LedgerLine[] = [];

  for (const line of lines) {
    // A reversal with its original on screen is placed under it below.
    if (line.reversesTransactionId !== null && byId.has(line.reversesTransactionId)) {
      continue;
    }

    ordered.push(line);

    const reversal = reversalFor.get(line.id);
    if (reversal !== undefined && !placed.has(reversal.id)) {
      ordered.push(reversal);
      placed.add(reversal.id);
    }
  }

  // A reversal could be appended twice if its original were reached twice; ids
  // are unique, so this is a guard rather than an expected case.
  const seen = new Set<string>();
  const unique = ordered.filter((line) => {
    if (seen.has(line.id)) return false;
    seen.add(line.id);
    return true;
  });

  return {
    ordered: unique,
    reversed: new Set(
      lines
        .filter((line) => line.reversedByTransactionId !== null)
        .map((line) => line.id),
    ),
  };
}

type Group =
  | { type: "single"; line: LedgerLine }
  | { type: "batch"; batchId: string; lines: LedgerLine[]; kind: TxnKind };

/**
 * One group per `batch_id`, in the order the newest member appears; every other
 * row stands alone. The ordered list already holds each batch's rows together
 * only if they are adjacent, so the group takes all of them wherever they are in
 * the visible set (§7's `batch_id` is the grouping key, not proximity).
 */
function groupByBatch(lines: LedgerLine[]): Group[] {
  const groups: Group[] = [];
  const batched = new Set<string>();

  for (const line of lines) {
    if (line.batchId === null) {
      groups.push({ type: "single", line });
      continue;
    }

    if (batched.has(line.batchId)) continue;
    batched.add(line.batchId);

    const members = lines.filter((candidate) => candidate.batchId === line.batchId);
    groups.push({
      type: "batch",
      batchId: line.batchId,
      lines: members,
      kind: line.kind,
    });
  }

  return groups;
}

/**
 * The batch's net effect: the whole the batch moved, or — when one player is
 * being viewed — what it did to them. A collect credits the collector the sum of
 * its rows, which is the same figure; a bankruptcy's row is already the cash.
 */
function batchNet(lines: LedgerLine[], playerId: string | null): number {
  return lines.reduce((total, line) => {
    if (playerId === null) return total + line.amount;

    const credited = partyPlayerId(line.to) === playerId ? line.amount : 0;
    const debited = partyPlayerId(line.from) === playerId ? line.amount : 0;

    return total + credited - debited;
  }, 0);
}

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

/**
 * When the movement happened, written once and the same on every machine.
 * UTC, because a timestamp is data and the table may be anywhere; a locale
 * format would move the date around the world.
 */
function formatWhen(at: string): string {
  const date = new Date(at);

  if (Number.isNaN(date.getTime())) return at;

  const pad = (value: number) => String(value).padStart(2, "0");

  return `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()} · ${pad(
    date.getUTCHours(),
  )}:${pad(date.getUTCMinutes())}`;
}
