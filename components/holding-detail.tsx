"use client";

import Link from "next/link";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Panel } from "@/components/ui/panel";
import { formatMoney } from "@/lib/money";
import type {
  BoardSpaceRow,
  GameStatus,
  HoldingWithSpace,
  PlayerCard,
} from "@/lib/types";

type HoldingDetailProps = {
  /** The space the banker tapped, from the board data (§6.7). */
  space: BoardSpaceRow;
  /** Its holding row when it has one: every ownable space does after Setup (§7). */
  holding: HoldingWithSpace | undefined;
  players: PlayerCard[];
  gameStatus: GameStatus;
  /** The game's currency symbol, read from the game row (§7). */
  currencySymbol: string;
  /** The ledger screen's URL with no space open, for Close. */
  closeHref: string;
  /** A buy is in flight: the controls are disabled and say so. */
  buying: boolean;
  /** The server's refusal, shown exactly as it arrived (§8). */
  failure: string | null;
  /** What the last successful buy did, in the banker's words. */
  status: string | null;
  /** Sends §8's body, `{ action: "buy", playerId }`, for the chosen buyer. */
  onBuy: (playerId: string) => void;
};

/**
 * §6.7's space detail: the facts of one space, and **Buy**.
 *
 * The price is the board's (`space.price`), never a figure typed here — §9 says
 * the client never supplies an amount, and §6.7's done-when says buying the
 * printed price with nothing entered should be the whole interaction.
 *
 * Buying asks **which player** before anything is sent, because the button and
 * the money are one action: pressing a player's name is the confirmation. The
 * four reasons a buy cannot go ahead (§13, CLAUDE.md: an action states why it
 * is disabled) are computed here and written beside the button; a space nobody
 * can own says it is not for sale and has no button at all.
 *
 * The banker can press once: `buying` comes from the screen, which holds the
 * request in flight, and every control here is disabled while it is true.
 */
export function HoldingDetail({
  space,
  holding,
  players,
  gameStatus,
  currencySymbol,
  closeHref,
  buying,
  failure,
  status,
  onBuy,
}: HoldingDetailProps) {
  const [choosingBuyer, setChoosingBuyer] = useState(false);

  const ownerId = holding?.owner_player_id ?? null;
  // A player the read did not carry still leaves the space owned: the name is
  // known where it can be, and "another player" rather than a blank.
  const ownerName =
    ownerId === null ? null : (players.find((player) => player.id === ownerId)?.name ?? null);
  const ownerLabel = ownerId === null ? "Unowned" : (ownerName ?? "Owned");
  const houses = holding?.houses ?? 0;

  const blocked = buyBlockedBecause();

  // The picker is only meaningful while the space is still buyable and no
  // request is out; after a successful buy the holding arrives owned and the
  // reason replaces the picker without a flash of a stale choice.
  const showBuyers = choosingBuyer && blocked === null;

  function buyBlockedBecause(): string | null {
    if (space.price === null) return null;
    if (buying) return "Buying…";
    if (gameStatus === "ended") return "This game has ended.";
    if (gameStatus === "setup") return "This game has not started yet.";
    if (holding === undefined) return "This space has no holding to buy.";
    if (ownerId !== null) return `Owned by ${ownerName ?? "another player"}.`;
    if (players.length === 0) return "There are no players in this game.";
    return null;
  }

  return (
    <Panel className="flex flex-col gap-4 p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <h2 className="truncate font-sans text-lg font-semibold text-text">{space.name}</h2>
          <span className="text-xs text-text-dim">
            {space.group_name ?? "No group"}
            {space.price !== null ? ` · ${formatMoney(space.price, currencySymbol)}` : ""}
          </span>
        </div>
        <Button asChild variant="ghost">
          <Link href={closeHref}>Close</Link>
        </Button>
      </div>

      <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
        <Fact label="Owner" value={ownerId === null ? "Unowned" : ownerLabel} />
        <Fact
          label="Houses"
          value={houses === 0 ? "None" : houses === 5 ? "Hotel" : String(houses)}
        />
        <Fact label="Mortgage" value={holding?.mortgaged ? "Mortgaged" : "Not mortgaged"} />
        <Fact
          label="Price"
          value={space.price === null ? "Not for sale" : formatMoney(space.price, currencySymbol)}
        />
        {space.house_cost === null ? null : (
          <Fact label="House cost" value={formatMoney(space.house_cost, currencySymbol)} />
        )}
        {space.mortgage_value === null ? null : (
          <Fact
            label="Mortgage value"
            value={formatMoney(space.mortgage_value, currencySymbol)}
          />
        )}
      </dl>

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

      {space.price === null ? (
        <p className="text-sm text-text-dim">This space is not for sale.</p>
      ) : (
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-3">
            <Button
              type="button"
              disabled={blocked !== null}
              onClick={() => setChoosingBuyer(true)}
            >
              {buying ? "Working…" : `Buy for ${formatMoney(space.price, currencySymbol)}`}
            </Button>
            {blocked !== null ? (
              <span className="text-xs text-text-dim">{blocked}</span>
            ) : null}
          </div>

          {showBuyers ? (
            <div className="flex flex-col gap-2">
              <p className="text-sm text-text">Who is buying?</p>
              <div className="flex flex-wrap gap-2">
                {players.map((player) => (
                  <Button
                    key={player.id}
                    type="button"
                    variant="outline"
                    disabled={buying || player.status === "bankrupt"}
                    onClick={() => onBuy(player.id)}
                  >
                    {player.name}
                    {player.status === "bankrupt" ? " (out)" : ""}
                  </Button>
                ))}
              </div>
              <span className="text-xs text-text-dim">
                The price is the board&apos;s. Pressing a player buys it for them.
              </span>
            </div>
          ) : null}
        </div>
      )}
    </Panel>
  );
}

/** One fact of the space. The label carries the meaning, not a colour. */
function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col">
      <dt className="text-xs text-text-dim">{label}</dt>
      <dd className="font-sans text-sm text-text">{value}</dd>
    </div>
  );
}
