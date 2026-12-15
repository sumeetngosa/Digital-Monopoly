"use client";

import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { ApiError, callApi } from "@/components/api-client";
import { ChargeRent, type RentCharge } from "@/components/charge-rent";
import { HoldingDetail } from "@/components/holding-detail";
import { PropertyLedger } from "@/components/property-ledger";
import { ScreenHeading } from "@/components/screen-heading";
import { Button } from "@/components/ui/button";
import { Panel } from "@/components/ui/panel";
import { formatMoney } from "@/lib/money";
import { computeRent } from "@/lib/rent";
import type {
  BoardSpaceRow,
  GameDetail,
  HoldingAction,
  HoldingActionRequest,
  HoldingActionResult,
  HoldingWithSpace,
  RentRequest,
  RentResult,
} from "@/lib/types";

type Screen =
  | { state: "loading" }
  | { state: "ready"; detail: GameDetail; spaces: BoardSpaceRow[] }
  | { state: "failed"; message: string };

function messageFor(error: unknown): string {
  return error instanceof ApiError ? error.message : "Something went wrong.";
}

/** What a successful §2 steps 13–14 write did, in the banker's words. */
function actionSentence(
  action: HoldingAction,
  owner: string,
  spaceName: string,
  amount: number,
  currencySymbol: string,
): string {
  const money = formatMoney(amount, currencySymbol);

  switch (action) {
    case "build_house":
      return `${owner} built a house on ${spaceName} for ${money}.`;
    case "build_hotel":
      return `${owner} built a hotel on ${spaceName} for ${money}.`;
    case "sell_house":
      return `${owner} sold a house on ${spaceName} for ${money}.`;
    case "sell_hotel":
      return `${owner} sold the hotel on ${spaceName} for ${money}.`;
    case "mortgage":
      return `${owner} mortgaged ${spaceName} for ${money}.`;
    case "redeem":
      return `${owner} redeemed ${spaceName} for ${money}.`;
  }
}

/**
 * §6.7's property ledger screen.
 *
 * The 40 spaces grouped by colour, in board order, and the way into one space's
 * detail — which is the URL: `?space=<space id>`. Keeping the open space in the
 * query rather than in component state means a banker can reload the screen, or
 * be sent a space from the table, and land on the same detail; it is also why
 * the ledger's rows work the same on the table and here.
 *
 * The detail's facts and its price come from the board read. Buying sends §8's
 * body — `{ action: "buy", playerId }` — and **nothing about the amount**: the
 * price the ledger shows and the price the route debits are both the board's
 * (§9). The screen then re-reads the game so the new owner and the new balance
 * are the server's, never a number adjusted here.
 */
export default function LedgerPage() {
  const { id } = useParams<{ id: string }>();
  const searchParams = useSearchParams();
  const openSpaceId = searchParams.get("space");

  const [screen, setScreen] = useState<Screen>({ state: "loading" });
  const [attempt, setAttempt] = useState(0);
  // One write at a time. The value is what is in flight, so only that button
  // says "Working…" and every other control is disabled.
  const [busy, setBusy] = useState<"buy" | HoldingAction | "rent" | null>(null);
  // One write at a time, and a same-tick second tap is stopped here before the
  // state guard has re-rendered.
  const writeInFlight = useRef(false);
  // A write's sentence belongs to the space it was about, so it carries that
  // space's id: opening another space starts with a clean panel, and the last
  // answer never appears under the wrong space. It also says which panel asked,
  // so a rent refusal is not printed twice — once under the space's actions and
  // once under the rent flow.
  const [outcome, setOutcome] = useState<{
    spaceId: string;
    flow: "holding" | "rent";
    failure: string | null;
    status: string | null;
  } | null>(null);
  // The dice total is the one input a utility's rent needs (§6.8). It belongs to
  // the space it was entered for: opening another space starts with no total,
  // so the working and the charge can never use one from the wrong space.
  const [rentDice, setRentDice] = useState<{
    spaceId: string;
    total: number | null;
  } | null>(null);

  useEffect(() => {
    let live = true;

    void (async () => {
      try {
        const detail = await callApi<GameDetail>(`/api/games/${id}`);
        if (!live) return;

        // A game that has not started has no ledger yet — §2 step 4 is still
        // where the banker is. The board is not read for it.
        if (detail.game.status === "setup") {
          if (live) {
            setScreen({ state: "ready", detail, spaces: [] });
            setBusy(null);
          }
          return;
        }

        const spaces = await callApi<BoardSpaceRow[]>(`/api/boards/${detail.game.board_set}`);
        if (live) {
          setScreen({ state: "ready", detail, spaces });
          // A written space's controls stay disabled until this read lands, so
          // the banker cannot start a second write against the old state.
          setBusy(null);
        }
      } catch (error) {
        if (live) {
          setScreen({ state: "failed", message: messageFor(error) });
          setBusy(null);
        }
      }
    })();

    return () => {
      live = false;
    };
  }, [id, attempt]);

  const retry = () => {
    setScreen({ state: "loading" });
    setAttempt((count) => count + 1);
  };

  if (screen.state === "loading") {
    return (
      <section className="mx-auto flex w-full max-w-2xl flex-col gap-5">
        <ScreenHeading
          title="The property ledger"
          backHref={`/games/${id}`}
          backLabel="Back to the table"
        />
        <Panel className="p-6 text-sm text-text-dim">Loading the ledger…</Panel>
      </section>
    );
  }

  if (screen.state === "failed") {
    return (
      <section className="mx-auto flex w-full max-w-2xl flex-col gap-5">
        <ScreenHeading
          title="The property ledger"
          backHref={`/games/${id}`}
          backLabel="Back to the table"
        />
        <Panel className="flex flex-col items-start gap-3 p-6">
          <p role="alert" className="text-sm text-lcd-alert">
            {screen.message}
          </p>
          <Button type="button" variant="outline" onClick={retry}>
            Try again
          </Button>
        </Panel>
      </section>
    );
  }

  const { detail, spaces } = screen;

  if (detail.game.status === "setup") {
    return (
      <section className="mx-auto w-full max-w-2xl">
        <Panel className="p-6 text-sm text-text-dim">This game has not started yet.</Panel>
      </section>
    );
  }

  const playerNames = Object.fromEntries(
    detail.players.map((player) => [player.id, player.name]),
  );

  const openSpace =
    openSpaceId === null ? undefined : spaces.find((space) => space.id === openSpaceId);
  const openHolding =
    openSpace === undefined
      ? undefined
      : detail.holdings.find((holding) => holding.space_id === openSpace.id);

  // §6.8's working, worked out here rather than in the panel: the screen reads
  // the game, and `computeRent` is the same pure rule the rent route applies
  // (§9 rule 4). The panel shows the amount and the basis; it does not compute
  // either. `diceTotal` is only asked for on a utility, and `computeRent` says
  // so when it is missing.
  const rentDiceTotal =
    rentDice !== null && rentDice.spaceId === openSpace?.id
      ? rentDice.total
      : null;
  const rentPreview =
    openSpace === undefined
      ? null
      : computeRent({
          space: openSpace,
          holdings: detail.holdings,
          diceTotal: rentDiceTotal,
        });

  async function buy(space: BoardSpaceRow, holding: HoldingWithSpace, playerId: string) {
    if (writeInFlight.current || busy !== null) return;
    writeInFlight.current = true;
    setBusy("buy");
    setOutcome(null);

    try {
      const result = await callApi<HoldingActionResult>(
        `/api/games/${detail.game.id}/holdings/${holding.id}`,
        { method: "POST", body: { action: "buy", playerId } },
      );

      const buyer = playerNames[playerId] ?? "The buyer";
      // The amount comes back on the transaction the route wrote, so the
      // sentence cannot disagree with what the ledger recorded.
      setOutcome({
        spaceId: space.id,
        flow: "holding",
        failure: null,
        status: `${buyer} bought ${space.name} for ${formatMoney(
          result.transaction.amount,
          detail.game.currency_symbol,
        )}.`,
      });

      // The owner and the balance are the read's, not this screen's: re-read.
      // `busy` stays set until that read lands (the effect clears it), so there
      // is no window in which the old, unowned holding is pressable again.
      setAttempt((count) => count + 1);
    } catch (error) {
      setOutcome({
        spaceId: space.id,
        flow: "holding",
        failure: messageFor(error),
        status: null,
      });
      setBusy(null);
    } finally {
      writeInFlight.current = false;
    }
  }

  /**
   * §2 steps 13–14: build, sell, mortgage or redeem, against §8's
   * `POST /api/holdings/[id]`.
   *
   * **The version is the one this screen read**, passed straight from the
   * holding — never a number kept elsewhere or omitted. A `409` is that version
   * being stale (§9 rule 10): the screen says someone changed the space and
   * re-reads, and keeps the controls disabled until the read lands, so the next
   * press carries what the server has now rather than retrying the stale one.
   * A `422` is a rule refusal and shows the server's own sentence.
   */
  async function act(space: BoardSpaceRow, holding: HoldingWithSpace, action: HoldingAction) {
    if (writeInFlight.current || busy !== null) return;
    writeInFlight.current = true;
    setBusy(action);
    setOutcome(null);

    const body: HoldingActionRequest = { action, version: holding.version };

    try {
      const result = await callApi<HoldingActionResult>(`/api/holdings/${holding.id}`, {
        method: "POST",
        body,
      });

      const owner = playerNames[holding.owner_player_id ?? ""] ?? "The owner";
      setOutcome({
        spaceId: space.id,
        flow: "holding",
        failure: null,
        status: actionSentence(
          action,
          owner,
          space.name,
          result.transaction.amount,
          detail.game.currency_symbol,
        ),
      });

      // The houses, the mortgage state and the version are the read's.
      setAttempt((count) => count + 1);
    } catch (error) {
      if (error instanceof ApiError && error.code === "conflict") {
        // The server's own sentence says the space changed and what to do; the
        // screen re-reads so the next press carries the version the server has.
        setOutcome({
          spaceId: space.id,
          flow: "holding",
          failure: messageFor(error),
          status: null,
        });
        setAttempt((count) => count + 1);
        return;
      }

      setOutcome({
        spaceId: space.id,
        flow: "holding",
        failure: messageFor(error),
        status: null,
      });
      setBusy(null);
    } finally {
      writeInFlight.current = false;
    }
  }

  /**
   * §2 step 12 and §6.8: charge rent on the open space.
   *
   * The holding id is the one this screen read, and the payer, dice total and
   * idempotency key are the confirmation's. **No amount crosses this boundary**:
   * §9 rule 4 says the route works the rent out from the board and the holdings,
   * and §8's `RentResult` is what the sentence prints — the figure the banker
   * read before confirming is `lib/rent.ts`'s working, and the ledger records the
   * server's.
   *
   * A `422`/`409` shows the server's own sentence and leaves the flow open so
   * the banker can read it and try again; the confirmation's idempotency key is
   * kept, so a retry cannot write a second row. On success the game is re-read,
   * and `busy` stays set until that read lands.
   */
  async function charge(
    space: BoardSpaceRow,
    holding: HoldingWithSpace,
    confirmed: RentCharge,
  ) {
    if (writeInFlight.current || busy !== null) return;
    writeInFlight.current = true;
    setBusy("rent");
    setOutcome(null);

    const body: RentRequest = {
      holdingId: holding.id,
      payerPlayerId: confirmed.payerPlayerId,
      ...(confirmed.diceTotal === undefined ? {} : { diceTotal: confirmed.diceTotal }),
      idempotencyKey: confirmed.idempotencyKey,
    };

    try {
      const result = await callApi<RentResult>(`/api/games/${detail.game.id}/rent`, {
        method: "POST",
        body,
      });

      const payer = playerNames[confirmed.payerPlayerId] ?? "The payer";
      const owner = playerNames[holding.owner_player_id ?? ""] ?? "the owner";
      setOutcome({
        spaceId: space.id,
        flow: "rent",
        failure: null,
        status: `${payer} paid ${owner} ${formatMoney(
          result.rent,
          detail.game.currency_symbol,
        )} rent for ${space.name}.`,
      });

      // The balance moved and the rent is in the ledger now: read them back.
      setAttempt((count) => count + 1);
    } catch (error) {
      setOutcome({
        spaceId: space.id,
        flow: "rent",
        failure: messageFor(error),
        status: null,
      });
      setBusy(null);
    } finally {
      writeInFlight.current = false;
    }
  }

  return (
    <section className="mx-auto flex w-full max-w-2xl flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <h1 className="truncate font-sans text-xl font-semibold text-text">
            The property ledger
          </h1>
          <span className="text-xs text-text-dim">
            {detail.game.name} · {detail.game.board_set.toUpperCase()} (
            {detail.game.currency_symbol})
          </span>
        </div>
        <Button asChild variant="ghost">
          <Link href={`/games/${detail.game.id}`}>Back to the table</Link>
        </Button>
      </div>

      {detail.game.status === "ended" ? (
        <Panel className="p-4 text-sm text-text-dim">
          This game has ended. The ledger is readable; nothing can change.
        </Panel>
      ) : null}

      {openSpace === undefined ? null : (
        <div className="flex flex-col gap-4">
          <HoldingDetail
            key={openSpace.id}
            space={openSpace}
            holding={openHolding}
            holdings={detail.holdings}
            players={detail.players}
            gameStatus={detail.game.status}
            currencySymbol={detail.game.currency_symbol}
            closeHref={`/games/${detail.game.id}/ledger`}
            // Rent is not one of the detail's controls. While a rent charge is
            // out, that panel's letters are inert (every handler below checks
            // `busy`), and its own buttons are re-enabled when the read lands.
            busy={busy === "rent" ? null : busy}
            failure={
              outcome?.spaceId === openSpace.id && outcome.flow === "holding"
                ? outcome.failure
                : null
            }
            status={
              outcome?.spaceId === openSpace.id && outcome.flow === "holding"
                ? outcome.status
                : null
            }
            onBuy={(playerId) => {
              if (openHolding !== undefined) void buy(openSpace, openHolding, playerId);
            }}
            onAct={(action) => {
              if (openHolding !== undefined) void act(openSpace, openHolding, action);
            }}
          />

          {openSpace.price === null ? null : (
            <ChargeRent
              key={`rent-${openSpace.id}`}
              space={openSpace}
              holding={openHolding}
              players={detail.players}
              gameStatus={detail.game.status}
              currencySymbol={detail.game.currency_symbol}
              diceTotal={rentDiceTotal}
              onDiceTotalChange={(total) =>
                setRentDice({ spaceId: openSpace.id, total })
              }
              rent={rentPreview?.allowed ? rentPreview.rent : null}
              working={rentPreview?.allowed ? rentPreview.working : null}
              refusal={
                rentPreview !== null && !rentPreview.allowed
                  ? rentPreview.message
                  : null
              }
              busy={busy === "rent"}
              failure={
                outcome?.spaceId === openSpace.id && outcome.flow === "rent"
                  ? outcome.failure
                  : null
              }
              status={
                outcome?.spaceId === openSpace.id && outcome.flow === "rent"
                  ? outcome.status
                  : null
              }
              onCharge={(confirmed) => {
                if (openHolding !== undefined) {
                  void charge(openSpace, openHolding, confirmed);
                }
              }}
            />
          )}
        </div>
      )}

      <PropertyLedger
        gameId={detail.game.id}
        spaces={spaces}
        holdings={detail.holdings}
        playerNames={playerNames}
        currencySymbol={detail.game.currency_symbol}
      />
    </section>
  );
}
