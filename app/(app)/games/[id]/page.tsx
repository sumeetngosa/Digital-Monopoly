"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { ApiError, callApi } from "@/components/api-client";
import { CardSlot } from "@/components/card-slot";
import { EndGameDialog } from "@/components/end-game-dialog";
import { PropertyLedger } from "@/components/property-ledger";
import { Button } from "@/components/ui/button";
import { Panel } from "@/components/ui/panel";
import type { BoardSpaceRow, GameDetail, GameRow, UpdateGameRequest } from "@/lib/types";

type Screen =
  | { state: "loading" }
  | { state: "ready"; detail: GameDetail; spaces: BoardSpaceRow[] }
  | { state: "failed"; message: string };

function messageFor(error: unknown): string {
  return error instanceof ApiError ? error.message : "Something went wrong.";
}

/**
 * §2 step 6: the table.
 *
 * Every player as a card with the balance the view gives, and below them the
 * property ledger. **The balances are rendered, never computed** — they arrive
 * from `GET /api/games/[id]`, which reads §7's `player_balances` view, and a
 * number here that disagreed with the ledger would be a bug in the read rather
 * than something to correct in a component.
 *
 * The board is read separately, because the table shows all 40 spaces and the
 * detail route returns holdings, which exist only for the spaces somebody can
 * own (§7). Both reads are §8 routes.
 */
export default function TablePage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const [screen, setScreen] = useState<Screen>({ state: "loading" });
  const [attempt, setAttempt] = useState(0);
  // §2 step 17: the End game dialog, and the one PATCH it sends. `ending` stays
  // set until the re-read lands, so the same confirmation cannot be sent twice.
  const [endOpen, setEndOpen] = useState(false);
  const [ending, setEnding] = useState(false);
  const [endFailure, setEndFailure] = useState<string | null>(null);

  useEffect(() => {
    let live = true;

    void (async () => {
      try {
        const detail = await callApi<GameDetail>(`/api/games/${id}`);
        if (!live) return;

        // A game that has not started has no table yet — §2 step 4 is still
        // where the banker is. The board is not read for it.
        if (detail.game.status === "setup") {
          setScreen({ state: "ready", detail, spaces: [] });
          setEnding(false);
          return;
        }

        const spaces = await callApi<BoardSpaceRow[]>(`/api/boards/${detail.game.board_set}`);
        if (live) {
          setScreen({ state: "ready", detail, spaces });
          setEnding(false);
        }
      } catch (error) {
        if (live) {
          setScreen({ state: "failed", message: messageFor(error) });
          setEnding(false);
        }
      }
    })();

    return () => {
      live = false;
    };
  }, [id, attempt]);

  // §2 step 3 sends a new game into Setup, and a banker who opens one from the
  // list lands here first. Same place either way.
  useEffect(() => {
    if (screen.state === "ready" && screen.detail.game.status === "setup") {
      router.replace(`/games/${id}/setup`);
    }
  }, [screen, id, router]);

  const retry = () => {
    setScreen({ state: "loading" });
    setAttempt((count) => count + 1);
  };

  if (screen.state === "loading") {
    return (
      <section className="mx-auto w-full max-w-2xl">
        <Panel className="p-6 text-sm text-text-dim">Loading the table…</Panel>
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

  const ended = detail.game.status === "ended";
  const winnerName =
    ended && detail.game.winner_player_id !== null
      ? (playerNames[detail.game.winner_player_id] ?? null)
      : null;

  /**
   * §2 step 17: end the game with the chosen winner, in one PATCH (§8's
   * `{ status: "ended", winnerPlayerId }`). The screen does not mark itself
   * ended — it re-reads, so the winner, the frozen controls and the ledger are
   * the server's.
   */
  async function endGame(winnerPlayerId: string) {
    if (ending) return;
    setEnding(true);
    setEndFailure(null);

    const body: UpdateGameRequest = { status: "ended", winnerPlayerId };

    try {
      await callApi<GameRow>(`/api/games/${id}`, { method: "PATCH", body });
      setEndOpen(false);
      // `ending` clears when the re-read lands (the effect above).
      setAttempt((count) => count + 1);
    } catch (error) {
      setEndFailure(messageFor(error));
      setEnding(false);
    }
  }

  return (
    <section className="mx-auto flex w-full max-w-2xl flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <h1 className="truncate font-sans text-xl font-semibold text-text">{detail.game.name}</h1>
          <span className="text-xs text-text-dim">
            {detail.game.status === "ended" ? "Finished" : "In play"} ·{" "}
            {detail.game.board_set.toUpperCase()} ({detail.game.currency_symbol})
          </span>
        </div>
        <Button asChild variant="ghost">
          <Link href="/games">Back to games</Link>
        </Button>
      </div>

      <CardSlot
        players={detail.players.map((player) => ({
          id: player.id,
          name: player.name,
          token: player.token,
          colour: player.colour,
          balance: player.balance,
          bankrupt: player.status === "bankrupt",
        }))}
        currencySymbol={detail.game.currency_symbol}
      />

      {ended ? (
        <Panel className="flex flex-col gap-1 p-4">
          <span className="text-sm font-medium text-text">
            {winnerName === null ? "The game has ended." : `${winnerName} won the game.`}
          </span>
          <span className="text-xs text-text-dim">
            The table is frozen; the ledger stays readable in History.
          </span>
        </Panel>
      ) : null}

      {/*
        §2 step 6: Bank opens the keypad. §2 step 17: once the game has ended the
        unit is closed, and every write control is disabled with its reason
        rather than hidden — Bank here, and the space detail and rent flow on
        the ledger. History stays open because the ledger is still readable.
      */}
      <div className="flex flex-wrap items-center gap-3">
        {ended ? (
          <Button type="button" variant="pay-bank" disabled>
            Bank
          </Button>
        ) : (
          <Button asChild variant="pay-bank">
            <Link href={`/games/${detail.game.id}/bank`}>Bank</Link>
          </Button>
        )}
        {ended ? (
          <span className="text-xs text-text-dim">This game has ended, so no money can move.</span>
        ) : null}

        <Button type="button" variant="default" disabled>
          History
        </Button>
        {/*
          History's screen is P5B-T03, in review in parallel. On `main` the
          button is still a placeholder with this note; the merge of that PR
          turns it into the link and removes the note.
        */}
        <span role="status" className="text-xs text-text-dim">
          History opens the ledger screen in Phase 5.
        </span>

        <Button
          type="button"
          variant="default"
          disabled={ended || ending}
          onClick={() => {
            setEndFailure(null);
            setEndOpen(true);
          }}
        >
          End game
        </Button>
        {ended ? (
          <span className="text-xs text-text-dim">This game has already ended.</span>
        ) : null}
      </div>

      <PropertyLedger
        gameId={detail.game.id}
        spaces={spaces}
        holdings={detail.holdings}
        playerNames={playerNames}
        currencySymbol={detail.game.currency_symbol}
      />

      <EndGameDialog
        open={endOpen}
        onOpenChange={(open) => {
          if (!open) setEndFailure(null);
          setEndOpen(open);
        }}
        players={detail.players}
        gameStatus={detail.game.status}
        busy={ending}
        failure={endFailure}
        onConfirm={(winnerPlayerId) => void endGame(winnerPlayerId)}
      />
    </section>
  );
}
