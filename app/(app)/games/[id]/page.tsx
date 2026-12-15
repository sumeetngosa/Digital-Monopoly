"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { ApiError, callApi } from "@/components/api-client";
import { BankruptDialog } from "@/components/bankrupt-dialog";
import { CardSlot } from "@/components/card-slot";
import { EndGameDialog } from "@/components/end-game-dialog";
import { PropertyLedger } from "@/components/property-ledger";
import { ScreenHeading } from "@/components/screen-heading";
import { UndoButton } from "@/components/undo-button";
import { Button } from "@/components/ui/button";
import { Panel } from "@/components/ui/panel";
import type {
  BankruptcyRequest,
  BankruptcyResult,
  BoardSpaceRow,
  GameDetail,
  GameRow,
  ReverseTransactionRequest,
  TransactionResult,
  UpdateGameRequest,
} from "@/lib/types";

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
  // §6.6's Undo. `undoing` stays set until the re-read lands, so one
  // confirmation cannot be sent twice.
  const [undoing, setUndoing] = useState(false);
  const [undoFailure, setUndoFailure] = useState<string | null>(null);
  const [undoStatus, setUndoStatus] = useState<string | null>(null);
  // §2 step 16's Bankrupt: the player whose card was tapped, and the one POST.
  const [bankruptTargetId, setBankruptTargetId] = useState<string | null>(null);
  const [bankrupting, setBankrupting] = useState(false);
  const [bankruptFailure, setBankruptFailure] = useState<string | null>(null);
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
          setUndoing(false);
          setBankrupting(false);
          setEnding(false);
          return;
        }

        const spaces = await callApi<BoardSpaceRow[]>(`/api/boards/${detail.game.board_set}`);
        if (live) {
          setScreen({ state: "ready", detail, spaces });
          setUndoing(false);
          setBankrupting(false);
          setEnding(false);
        }
      } catch (error) {
        if (live) {
          setScreen({ state: "failed", message: messageFor(error) });
          setUndoing(false);
          setBankrupting(false);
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
      <section className="mx-auto flex w-full max-w-2xl flex-col gap-6">
        <ScreenHeading title="The table" backHref="/games" backLabel="Back to games" />
        <Panel className="p-6 text-sm text-text-dim">Loading the table…</Panel>
      </section>
    );
  }

  if (screen.state === "failed") {
    return (
      <section className="mx-auto flex w-full max-w-2xl flex-col gap-6">
        <ScreenHeading title="The table" backHref="/games" backLabel="Back to games" />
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

  /**
   * §6.6: reverse the last movement. The body is §8's `{ idempotencyKey }` and
   * nothing else — the row tells the server which entry, and the server writes
   * the opposite row. The screen re-reads so the balances and the ledger are the
   * server's, including the reversal the Undo then refuses to reverse again.
   */
  async function undo(transactionId: string, idempotencyKey: string) {
    if (undoing) return;
    setUndoing(true);
    setUndoFailure(null);
    setUndoStatus(null);

    const body: ReverseTransactionRequest = { idempotencyKey };

    try {
      await callApi<TransactionResult>(`/api/transactions/${transactionId}/reverse`, {
        method: "POST",
        body,
      });
      setUndoStatus("The last entry was reversed. Both rows stay in the ledger.");
      // `undoing` clears when the re-read lands (the effect above).
      setAttempt((count) => count + 1);
    } catch (error) {
      setUndoFailure(messageFor(error));
      setUndoing(false);
    }
  }

  /**
   * §2 step 16 and §6.9: declare the chosen player bankrupt. The body is §8's
   * `{ playerId, creditorPlayerId, idempotencyKey }` — no amount and no property
   * list; the RPC moves the cash and every holding in one transaction. The
   * screen re-reads so the card greys out and the ledger shows the batch.
   */
  async function bankrupt(
    playerId: string,
    creditorPlayerId: string | null,
    idempotencyKey: string,
  ) {
    if (bankrupting) return;
    setBankrupting(true);
    setBankruptFailure(null);

    const body: BankruptcyRequest = { playerId, creditorPlayerId, idempotencyKey };

    try {
      await callApi<BankruptcyResult>(
        `/api/games/${detail.game.id}/bankruptcy`,
        { method: "POST", body },
      );
      setBankruptTargetId(null);
      // `bankrupting` clears when the re-read lands (the effect above).
      setAttempt((count) => count + 1);
    } catch (error) {
      setBankruptFailure(messageFor(error));
      setBankrupting(false);
    }
  }

  const bankruptTarget =
    bankruptTargetId === null
      ? null
      : (detail.players.find((player) => player.id === bankruptTargetId) ?? null);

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
          // §2 step 16: **Bankrupt** opens from an active player's card. The
          // card carries the footer action; an ended game keeps it, disabled,
          // with its reason beside it — never hidden.
          onBankrupt:
            player.status === "active"
              ? () => {
                  setBankruptFailure(null);
                  setBankruptTargetId(player.id);
                }
              : undefined,
          bankruptDisabledReason:
            player.status === "active" && detail.game.status !== "active"
              ? "This game has ended."
              : null,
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
        §2 step 6: Bank opens the keypad, History opens the full ledger.
        §2 step 17: once the game has ended every write control is disabled with
        its reason rather than hidden — Bank here, and the space detail and rent
        flow on the ledger. History stays open because the ledger is readable.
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

        <Button asChild variant="default">
          <Link href={`/games/${detail.game.id}/history`}>History</Link>
        </Button>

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

      <UndoButton
        transactions={detail.transactions}
        players={detail.players}
        gameStatus={detail.game.status}
        currencySymbol={detail.game.currency_symbol}
        busy={undoing}
        failure={undoFailure}
        status={undoStatus}
        onConfirm={(transactionId, idempotencyKey) => {
          void undo(transactionId, idempotencyKey);
        }}
      />

      <PropertyLedger
        gameId={detail.game.id}
        spaces={spaces}
        holdings={detail.holdings}
        playerNames={playerNames}
        currencySymbol={detail.game.currency_symbol}
      />

      {bankruptTarget === null ? null : (
        <BankruptDialog
          open
          onOpenChange={(open) => {
            if (!open) {
              setBankruptTargetId(null);
              setBankruptFailure(null);
            }
          }}
          player={bankruptTarget}
          players={detail.players}
          holdings={detail.holdings}
          currencySymbol={detail.game.currency_symbol}
          gameStatus={detail.game.status}
          busy={bankrupting}
          failure={bankruptFailure}
          onConfirm={(creditorPlayerId, idempotencyKey) => {
            void bankrupt(bankruptTarget.id, creditorPlayerId, idempotencyKey);
          }}
        />
      )}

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
