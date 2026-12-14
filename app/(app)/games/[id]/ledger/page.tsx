"use client";

import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { ApiError, callApi } from "@/components/api-client";
import { HoldingDetail } from "@/components/holding-detail";
import { PropertyLedger } from "@/components/property-ledger";
import { Button } from "@/components/ui/button";
import { Panel } from "@/components/ui/panel";
import { formatMoney } from "@/lib/money";
import type {
  BoardSpaceRow,
  GameDetail,
  HoldingActionResult,
  HoldingWithSpace,
} from "@/lib/types";

type Screen =
  | { state: "loading" }
  | { state: "ready"; detail: GameDetail; spaces: BoardSpaceRow[] }
  | { state: "failed"; message: string };

function messageFor(error: unknown): string {
  return error instanceof ApiError ? error.message : "Something went wrong.";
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
  const [buying, setBuying] = useState(false);
  // A buy's sentence belongs to the space it was about, so it carries that
  // space's id: opening another space starts with a clean panel, and the last
  // answer never appears under the wrong space.
  const [outcome, setOutcome] = useState<{
    spaceId: string;
    failure: string | null;
    status: string | null;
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
            setBuying(false);
          }
          return;
        }

        const spaces = await callApi<BoardSpaceRow[]>(`/api/boards/${detail.game.board_set}`);
        if (live) {
          setScreen({ state: "ready", detail, spaces });
          // A bought space's controls stay disabled until this read lands, so
          // the banker cannot start a second buy against the pre-buy state.
          setBuying(false);
        }
      } catch (error) {
        if (live) {
          setScreen({ state: "failed", message: messageFor(error) });
          setBuying(false);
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
      <section className="mx-auto w-full max-w-2xl">
        <Panel className="p-6 text-sm text-text-dim">Loading the ledger…</Panel>
      </section>
    );
  }

  if (screen.state === "failed") {
    return (
      <section className="mx-auto w-full max-w-2xl">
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

  async function buy(space: BoardSpaceRow, holding: HoldingWithSpace, playerId: string) {
    if (buying) return;
    setBuying(true);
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
        failure: null,
        status: `${buyer} bought ${space.name} for ${formatMoney(
          result.transaction.amount,
          detail.game.currency_symbol,
        )}.`,
      });

      // The owner and the balance are the read's, not this screen's: re-read.
      // `buying` stays true until that read lands (the effect turns it off), so
      // there is no window in which the old, unowned holding is pressable again.
      setAttempt((count) => count + 1);
    } catch (error) {
      setOutcome({ spaceId: space.id, failure: messageFor(error), status: null });
      setBuying(false);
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

      {openSpace === undefined ? null : (
        <HoldingDetail
          key={openSpace.id}
          space={openSpace}
          holding={openHolding}
          players={detail.players}
          gameStatus={detail.game.status}
          currencySymbol={detail.game.currency_symbol}
          closeHref={`/games/${detail.game.id}/ledger`}
          buying={buying}
          failure={outcome?.spaceId === openSpace.id ? outcome.failure : null}
          status={outcome?.spaceId === openSpace.id ? outcome.status : null}
          onBuy={(playerId) => {
            if (openHolding !== undefined) void buy(openSpace, openHolding, playerId);
          }}
        />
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
