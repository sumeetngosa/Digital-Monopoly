"use client";

import Link from "next/link";
import { useState } from "react";
import {
  BOARD_MESSAGES,
  checkBuild,
  houseCost,
  isStreet,
  mortgageValue,
  redeemCost,
  sellHouseBack,
} from "@/lib/board";
import { Button } from "@/components/ui/button";
import { Panel } from "@/components/ui/panel";
import { formatMoney } from "@/lib/money";
import type {
  BoardSpaceRow,
  GameStatus,
  HoldingAction,
  HoldingWithSpace,
  PlayerCard,
} from "@/lib/types";

/**
 * §2 steps 13–14's five actions, in the order the panel offers them.
 *
 * The sell control follows the space: a street with houses sells one house, a
 * hotel sells the whole hotel back as four houses (§6.7, §8 `sell_hotel`). With
 * no houses it is disabled and says so.
 */
function actionsFor(houses: number): { action: HoldingAction; label: string }[] {
  return [
    { action: "build_house", label: "Build house" },
    { action: "build_hotel", label: "Build hotel" },
    houses === 5
      ? { action: "sell_hotel", label: "Sell hotel" }
      : { action: "sell_house", label: "Sell house" },
    { action: "mortgage", label: "Mortgage" },
    { action: "redeem", label: "Redeem" },
  ];
}

/** One request at a time, whether it is §2 step 11's buy or steps 13–14. */
type Busy = "buy" | HoldingAction | null;

type HoldingDetailProps = {
  /** The space the banker tapped, from the board data (§6.7). */
  space: BoardSpaceRow;
  /** Its holding row when it has one: every ownable space does after Setup (§7). */
  holding: HoldingWithSpace | undefined;
  /** The game's own holdings, every ownable space: the group rules need them all (§6.7). */
  holdings: HoldingWithSpace[];
  players: PlayerCard[];
  gameStatus: GameStatus;
  /** The game's currency symbol, read from the game row (§7). */
  currencySymbol: string;
  /** The ledger screen's URL with no space open, for Close. */
  closeHref: string;
  /** The request in flight, if any: every control is disabled and says so. */
  busy: Busy;
  /** The server's refusal, shown exactly as it arrived (§8). */
  failure: string | null;
  /** What the last successful write did, in the banker's words. */
  status: string | null;
  /** Sends §8's body, `{ action: "buy", playerId }`, for the chosen buyer. */
  onBuy: (playerId: string) => void;
  /** Sends §8's body, `{ action, version }`, with the version this screen read. */
  onAct: (action: HoldingAction) => void;
};

/**
 * §6.7's space detail: the facts of one space, **Buy**, and — once it is owned —
 * the five changes of §2 steps 13–14.
 *
 * The price, the house cost, the mortgage value and the redemption amount are
 * the board's (`space`), never figures typed here — §9 says the client never
 * supplies an amount, and the route reads the same row.
 *
 * **The version sent with an action is the one this screen read.** There is no
 * number kept here and none invented: the holding arrives from the read and is
 * passed straight back. That is what makes §9 rule 10's stale-version refusal
 * possible, and the screen treats a 409 as "someone changed this space", not as
 * something to retry with the same number.
 *
 * The sell control follows the space: houses 1–4 sell a house, a hotel sells the
 * hotel back as four houses, and no houses means there is nothing to sell. Both
 * return half the house cost (`sellHouseBack`).
 *
 * Buying asks **which player** before anything is sent, because the button and
 * the money are one action. Every disabled action says why in words, beside it,
 * because §13 forbids carrying the reason in colour alone. **The build rules are
 * `lib/board.ts`'s**: `checkBuild` decides, and its message is the sentence the
 * banker reads — this component does not re-decide a rule the route applies.
 * The banker can press once: `busy` comes from the screen, which holds the
 * request in flight, and every control here is disabled while it is not null.
 */
export function HoldingDetail({
  space,
  holding,
  holdings,
  players,
  gameStatus,
  currencySymbol,
  closeHref,
  busy,
  failure,
  status,
  onBuy,
  onAct,
}: HoldingDetailProps) {
  const [choosingBuyer, setChoosingBuyer] = useState(false);

  const ownerId = holding?.owner_player_id ?? null;
  // A player the read did not carry still leaves the space owned: the name is
  // known where it can be, and "another player" rather than a blank.
  const ownerName =
    ownerId === null ? null : (players.find((player) => player.id === ownerId)?.name ?? null);
  const ownerLabel = ownerId === null ? "Unowned" : (ownerName ?? "Owned");
  const houses = holding?.houses ?? 0;

  const rules: RuleContext = { space, holding, holdings, gameStatus };
  const blocked = buyBlockedBecause();

  // The picker is only meaningful while the space is still buyable and no
  // request is out; after a successful buy the holding arrives owned and the
  // reason replaces the picker without a flash of a stale choice.
  const showBuyers = choosingBuyer && blocked === null;

  function buyBlockedBecause(): string | null {
    if (space.price === null) return null;
    if (busy !== null) return "Working…";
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
        <Fact label="Owner" value={ownerLabel} />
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
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center gap-3">
              <Button
                type="button"
                disabled={blocked !== null || busy !== null}
                onClick={() => setChoosingBuyer(true)}
              >
                {busy === "buy"
                  ? "Working…"
                  : `Buy for ${formatMoney(space.price, currencySymbol)}`}
              </Button>
              {blocked !== null ? <span className="text-xs text-text-dim">{blocked}</span> : null}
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
                      disabled={busy !== null || player.status === "bankrupt"}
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

          <div className="flex flex-col gap-2">
            {actionsFor(houses).map(({ action, label }) => {
              const reason = actionReason(action, rules);
              return (
                <div key={action} className="flex flex-wrap items-center gap-3">
                  <Button
                    type="button"
                    disabled={reason !== null || busy !== null}
                    onClick={() => onAct(action)}
                  >
                    {busy === action ? "Working…" : label}
                  </Button>
                  <span className="text-xs text-text-dim">
                    {reason ?? actionAmountLine(action, space, currencySymbol)}
                  </span>
                </div>
              );
            })}
          </div>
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

// ---------------------------------------------------------------------------
// §2 steps 13–14's disabled reasons and amounts.
//
// The rules are `lib/board.ts`'s, not this component's: `checkBuild` runs §6.7's
// whole build test and its message is the reason written beside the button. The
// amounts are the board row's through the same helpers the route uses, so the
// figure shown and the figure debited cannot drift. Nothing here copies a rule:
// the route re-checks in the transaction and is the authority (§9).
// ---------------------------------------------------------------------------

type RuleContext = {
  space: BoardSpaceRow;
  holding: HoldingWithSpace | undefined;
  holdings: HoldingWithSpace[];
  gameStatus: GameStatus;
};

/**
 * Why an action cannot be pressed, or null when it can.
 *
 * Builds defer entirely to `lib/board.ts`; the other three are the state of the
 * holding itself (what is on the space, and whether it is mortgaged), which is
 * what the route checks before it moves money.
 */
function actionReason(action: HoldingAction, context: RuleContext): string | null {
  const { space, holding, holdings, gameStatus } = context;
  const ownerId = holding?.owner_player_id ?? null;

  if (gameStatus === "ended") return "This game has ended.";
  if (gameStatus === "setup") return "This game has not started yet.";
  if (holding === undefined || ownerId === null) return "This space is not owned.";

  if (action === "build_house" || action === "build_hotel") {
    const check = checkBuild(action, { space, holdings, playerId: ownerId });
    return check.allowed ? null : check.message;
  }

  if (action === "sell_house" || action === "sell_hotel") {
    if (!isStreet(space)) return BOARD_MESSAGES.notStreet;
    if (holding.houses === 0) return "There is no house to sell.";
    // The label follows the state, so these guards are belt and braces: a
    // hotel sells as a hotel, and a house sells as a house.
    if (action === "sell_house" && holding.houses === 5) {
      return "A hotel cannot be sold as a house.";
    }
    if (action === "sell_hotel" && holding.houses !== 5) return "There is no hotel to sell.";
    if (sellHouseBack(space) === null) return "Half the house cost is not a whole amount.";
    return null;
  }

  if (action === "mortgage") {
    if (holding.houses > 0) return "Sell the houses before mortgaging.";
    if (holding.mortgaged) return "This space is already mortgaged.";
    return null;
  }

  if (!holding.mortgaged) return "This space is not mortgaged.";
  return null;
}

/** What the action moves, in minor units, through `lib/board.ts` (§6.7). */
function actionAmount(action: HoldingAction, space: BoardSpaceRow): number | null {
  switch (action) {
    case "build_house":
    case "build_hotel":
      return houseCost(space);
    case "sell_house":
    case "sell_hotel":
      return sellHouseBack(space);
    case "mortgage":
      return mortgageValue(space);
    case "redeem":
      return redeemCost(space);
    default:
      return null;
  }
}

/** The amount, said the way the money moves: costs, returns, pays. */
function actionAmountLine(
  action: HoldingAction,
  space: BoardSpaceRow,
  currencySymbol: string,
): string {
  const amount = actionAmount(action, space);
  if (amount === null) return "";

  const verb =
    action === "sell_house" || action === "sell_hotel"
      ? "Returns"
      : action === "mortgage"
        ? "Pays"
        : "Costs";
  return `${verb} ${formatMoney(amount, currencySymbol)}.`;
}
