"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { LcdDisplay } from "@/components/lcd-display";
import { Panel } from "@/components/ui/panel";
import { isOwnable } from "@/lib/board";
import { formatMoney } from "@/lib/money";
import { DICE_TOTAL_MAX, DICE_TOTAL_MIN, RENT_MESSAGES } from "@/lib/rent";
import type {
  BoardSpaceRow,
  GameStatus,
  HoldingWithSpace,
  PlayerCard,
  RentWorking,
} from "@/lib/types";

/**
 * What the banker confirms: `POST /api/games/[id]/rent`'s inputs beyond the
 * holding id, which the ledger screen adds from the space it has open (§8).
 *
 * `diceTotal` is present only for a utility — a street or a railroad does not
 * have one, and §8's body leaves it out (§6.8).
 */
export type RentCharge = {
  payerPlayerId: string;
  diceTotal?: number;
  /** One per confirmed charge, so a double tap writes one ledger row (§9). */
  idempotencyKey: string;
};

type ChargeRentProps = {
  /** The space the banker tapped, from the board data (§6.7). */
  space: BoardSpaceRow;
  /** Its holding row when it has one: every ownable space does after Setup (§7). */
  holding: HoldingWithSpace | undefined;
  players: PlayerCard[];
  gameStatus: GameStatus;
  /** The game's currency symbol, read from the game row (§7). */
  currencySymbol: string;
  /** The dice total the banker chose. The ledger screen keeps it, because it works out the rent. */
  diceTotal: number | null;
  /** Reports the dice choice back to the ledger screen. */
  onDiceTotalChange: (total: number | null) => void;
  /** The rent the ledger screen worked out with `lib/rent.ts`, or null when it cannot charge. */
  rent: number | null;
  /** How that rent was reached, from the same rule (§6.8, `RentWorking`). */
  working: RentWorking | null;
  /** Why the rule cannot charge this space yet — a utility without a dice total. */
  refusal: string | null;
  /** A charge is in flight: every control is disabled and says so. */
  busy: boolean;
  /** The server's refusal, shown exactly as it arrived (§8). */
  failure: string | null;
  /** What the last successful charge did, in the banker's words. */
  status: string | null;
  /** Sends the confirmed charge; the ledger screen owns the request and the re-read. */
  onCharge: (charge: RentCharge) => void;
};

/**
 * §2 step 12 and §6.8: **Charge rent** on an owned space.
 *
 * **Rent is never keyed in.** The banker chooses who is paying and the amount
 * comes from the rule: a street's printed table (doubled on an unimproved lot
 * when the owner holds the whole, unmortgaged group), a railroad's count held,
 * and a utility's dice total. The dice total is the one thing the unit asks for,
 * because it is the only input the board cannot supply (§6.8), and it is asked
 * before the amount is shown.
 *
 * **The working arrives already worked out.** The ledger screen calls
 * `lib/rent.ts`'s `computeRent` — the same pure rule the rent route applies — and
 * passes the rent and its `RentWorking` here; this component holds no rule and no
 * amount of its own, and never works one out. The server's `RentResult` is still
 * the authority: the ledger screen shows the rent the route returned in its
 * confirmation sentence, and re-reads the game after the write.
 *
 * **A mortgaged space charges nothing** (§6.8). Its button is disabled and says
 * "Mortgaged — no rent is due."; no request is made.
 *
 * **One confirmation, one idempotency key.** The key is made when the banker
 * confirms and kept while the same charge is retried, so a double tap or a retry
 * after a failed request cannot move money twice (§9). Choosing a different
 * payer or dice total is a different charge and gets a fresh key.
 */
export function ChargeRent({
  space,
  holding,
  players,
  gameStatus,
  currencySymbol,
  diceTotal,
  onDiceTotalChange,
  rent,
  working,
  refusal,
  busy,
  failure,
  status,
  onCharge,
}: ChargeRentProps) {
  const [open, setOpen] = useState(false);
  const [payerId, setPayerId] = useState<string | null>(null);
  const [idempotencyKey, setIdempotencyKey] = useState<string | null>(null);

  const ownerId = holding?.owner_player_id ?? null;
  const ownerPlayer = players.find((player) => player.id === ownerId);
  const ownerLabel = ownerPlayer?.name ?? "The owner";
  const isUtility = space.kind === "utility";
  const allowed = rent !== null;
  const blocked = chargeBlockedBecause();

  // A charged confirmation is finished: its key is still held (a retry of the
  // same charge must carry it) but the flow closes and the ledger screen's
  // sentence stands in its place. Pressing Charge rent again clears the key,
  // which opens a genuinely new flow with a new key.
  const completed = idempotencyKey !== null && status !== null && !busy;
  const flowOpen = open && !completed;

  function start() {
    setOpen(true);
    setPayerId(null);
    onDiceTotalChange(null);
    setIdempotencyKey(null);
  }

  function cancel() {
    setOpen(false);
    setPayerId(null);
    onDiceTotalChange(null);
    setIdempotencyKey(null);
  }

  function chargeBlockedBecause(): string | null {
    if (gameStatus === "ended") return "This game has ended, so no rent is due.";
    if (gameStatus === "setup") return "This game has not started yet.";
    if (!isOwnable(space)) return RENT_MESSAGES.notOwnable;
    if (holding === undefined || ownerId === null) return RENT_MESSAGES.notOwned;
    if (holding.mortgaged) return "Mortgaged — no rent is due.";
    if (players.every((player) => player.id === ownerId || player.status === "bankrupt")) {
      return "There is nobody else at the table who can pay the rent.";
    }
    return null;
  }

  function choosePayer(playerId: string) {
    setPayerId(playerId);
    // A different payer is a different charge, so any key from a previous
    // confirmation must not be reused.
    setIdempotencyKey(null);
  }

  function chooseDice(value: string) {
    onDiceTotalChange(value === "" ? null : Number(value));
    setIdempotencyKey(null);
  }

  function confirm() {
    if (busy || payerId === null || blocked !== null || !allowed) return;

    // The key is made once for this confirmation and kept until the selection
    // changes or the charge succeeds, so a retry after an unclear failure
    // cannot write a second row (§9). A second tap is stopped before here by the
    // disabled button and the ledger screen's `busy`.
    const key = idempotencyKey ?? crypto.randomUUID();
    if (idempotencyKey === null) setIdempotencyKey(key);

    onCharge({
      payerPlayerId: payerId,
      // §8: a utility sends the dice total; a street or railroad does not.
      ...(isUtility && diceTotal !== null ? { diceTotal } : {}),
      idempotencyKey: key,
    });
  }

  const workingText =
    payerId !== null && rent !== null && working !== null
      ? rentWorkingSentence(
          space,
          holding?.houses ?? 0,
          working,
          rent,
          currencySymbol,
        )
      : null;

  return (
    <Panel className="flex flex-col gap-4 p-4">
      <div className="flex flex-col gap-1">
        <h2 className="font-sans text-lg font-semibold text-text">Rent</h2>
        <span className="text-xs text-text-dim">
          {ownerId === null ? "No owner" : `Owed to ${ownerLabel}`}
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
          <Button
            type="button"
            disabled={blocked !== null || busy}
            onClick={start}
          >
            Charge rent
          </Button>
          {blocked !== null ? (
            <span className="text-xs text-text-dim">{blocked}</span>
          ) : null}
        </div>
      ) : (
        <div className="flex flex-col gap-4">
          {isUtility ? (
            <div className="flex flex-col gap-2">
              <label
                htmlFor={`rent-dice-${space.id}`}
                className="text-sm text-text"
              >
                Dice total ({DICE_TOTAL_MIN}–{DICE_TOTAL_MAX})
              </label>
              <select
                id={`rent-dice-${space.id}`}
                value={diceTotal === null ? "" : String(diceTotal)}
                disabled={busy}
                onChange={(event) => chooseDice(event.target.value)}
                className="h-11 rounded-key border border-unit-edge bg-unit-panel px-3 text-sm text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-lcd-digit"
              >
                <option value="">Choose the dice total</option>
                {Array.from(
                  { length: DICE_TOTAL_MAX - DICE_TOTAL_MIN + 1 },
                  (_, index) => DICE_TOTAL_MIN + index,
                ).map((total) => (
                  <option key={total} value={String(total)}>
                    {total}
                  </option>
                ))}
              </select>
              <span className="text-xs text-text-dim">
                A utility&apos;s rent is the dice total times four (times ten with both).
              </span>
            </div>
          ) : null}

          <div className="flex flex-col gap-2">
            <p className="text-sm text-text">Who is paying the rent?</p>
            <div className="flex flex-wrap gap-2">
              {players.map((player) => {
                const isOwner = player.id === ownerId;
                const isBankrupt = player.status === "bankrupt";

                return (
                  <Button
                    key={player.id}
                    type="button"
                    variant={player.id === payerId ? "default" : "outline"}
                    aria-pressed={player.id === payerId}
                    disabled={busy || isOwner || isBankrupt}
                    onClick={() => choosePayer(player.id)}
                  >
                    {player.name}
                    {isOwner ? " (owner)" : isBankrupt ? " (out)" : ""}
                  </Button>
                );
              })}
            </div>
            {ownerId !== null && players.every(
              (player) => player.id === ownerId || player.status === "bankrupt",
            ) ? (
              <span className="text-xs text-text-dim">
                Nobody else at the table can pay this rent.
              </span>
            ) : null}
          </div>

          {payerId === null ? (
            <span className="text-xs text-text-dim">
              Choose the payer to see the amount.
            </span>
          ) : (
            <div className="flex flex-col gap-3">
              {rent !== null && workingText !== null ? (
                <div className="flex flex-col gap-2">
                  <LcdDisplay
                    amount={rent}
                    currencySymbol={currencySymbol}
                    label="Rent due"
                  />
                  <p className="text-sm text-text">{workingText}</p>
                </div>
              ) : refusal !== null ? (
                <p className="text-sm text-text-dim">{refusal}</p>
              ) : null}

              <div className="flex flex-wrap items-center gap-3">
                <Button
                  type="button"
                  variant="pay-player"
                  size="key"
                  disabled={busy || !allowed}
                  onClick={confirm}
                >
                  {busy ? "Charging…" : "Charge rent"}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  disabled={busy}
                  onClick={cancel}
                >
                  Cancel
                </Button>
              </div>
            </div>
          )}
        </div>
      )}
    </Panel>
  );
}

/** How many houses the space carries, said the way the table says it (§6.7). */
function housesLabel(houses: number): string {
  if (houses === 5) return "a hotel";
  if (houses === 0) return "no houses";
  return houses === 1 ? "1 house" : `${houses} houses`;
}

/**
 * §2 step 12's "how it worked it out": the space, the fact the rule used and
 * the amount. The shapes are `RentWorking`'s (§8) — the basis, the count held,
 * the doubled group and the dice total — never an amount the screen chose.
 */
export function rentWorkingSentence(
  space: BoardSpaceRow,
  houses: number,
  working: RentWorking,
  rent: number,
  currencySymbol: string,
): string {
  const money = formatMoney(rent, currencySymbol);

  switch (working.basis) {
    case "street":
      // `RentWorking` carries the group, not the house count, so the count is
      // the holding's, passed by the caller that read it (§7).
      return `${space.name}, ${housesLabel(houses)}, ${
        working.doubled ? "full group — doubled, " : ""
      }${money}`;
    case "railroad":
      return `${space.name}, ${working.ownedInGroup} owned, ${money}`;
    case "utility":
      return `${space.name}, dice ${working.diceTotal ?? "—"}, ${
        working.ownedInGroup >= 2 ? "both owned, " : ""
      }${money}`;
  }
}
