"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { ApiError, callApi } from "@/components/api-client";
import { CardSlot } from "@/components/card-slot";
import { Keypad, amountFrom } from "@/components/keypad";
import { LcdDisplay } from "@/components/lcd-display";
import { Button } from "@/components/ui/button";
import { Panel } from "@/components/ui/panel";
import type { CreateTransactionRequest, GameDetail, TransactionResult } from "@/lib/types";

/** The body §8 wants, before the key is attached. */
type PaymentBody = Omit<CreateTransactionRequest, "idempotencyKey">;

/** The three ways money leaves the keypad. §6.4's fourth, Collect, is its own flow. */
type Action = "pay-in" | "pay-bank" | "pay-player";

type Screen =
  | { state: "loading" }
  | { state: "ready"; game: GameDetail }
  | { state: "failed"; message: string };

function messageFor(error: unknown): string {
  return error instanceof ApiError ? error.message : "Something went wrong.";
}

/**
 * §6.4's banking unit: the card slot, the keypad and the three buttons.
 *
 * The screen holds one thing at a time — a card in the slot, an amount on the
 * keypad, and a payee if the banker is paying one player from another. §2 steps
 * 7–9 are the three shapes that produces, and **paying another player is two
 * steps on purpose**: the payer's card, the amount, PAY ANOTHER PLAYER, then the
 * payee's card, then PAY IN. Building it as one step would lose the moment the
 * unit asks who is being paid.
 *
 * §2 step 10's collect flow, step 15's below-zero confirmation and §6.10's four
 * sounds belong to the next task in this lane. Nothing here is shaped to prevent
 * them: the amount is a number and a write, and the running total is a second
 * figure on the same display.
 */
export default function BankPage() {
  const { id } = useParams<{ id: string }>();
  const [screen, setScreen] = useState<Screen>({ state: "loading" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;

    void (async () => {
      try {
        const game = await callApi<GameDetail>(`/api/games/${id}`);
        if (live) setScreen({ state: "ready", game });
      } catch (error) {
        if (live) setScreen({ state: "failed", message: messageFor(error) });
      }
    })();

    return () => {
      live = false;
    };
  }, [id, attempt]);

  const reload = () => setAttempt((count) => count + 1);

  const retry = () => {
    setScreen({ state: "loading" });
    reload();
  };

  if (screen.state === "loading") {
    return (
      <section className="mx-auto w-full max-w-2xl">
        <Panel className="p-6 text-sm text-text-dim">Loading the unit…</Panel>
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

  return <Unit game={screen.game} onChanged={reload} />;
}

function Unit({ game, onChanged }: { game: GameDetail; onChanged: () => void }) {
  const symbol = game.game.currency_symbol;
  const players = game.players;

  const [insertedId, setInsertedId] = useState<string | null>(null);
  const [digits, setDigits] = useState("");
  const [choosingPayee, setChoosingPayee] = useState(false);
  const [payeeId, setPayeeId] = useState<string | null>(null);
  const [busy, setBusy] = useState<Action | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  // One key per intent: made when the banker first presses a pay button, kept
  // through a retry so a second attempt cannot charge twice, and dropped the
  // moment the intent changes. §9 requires the key; this is what makes it mean
  // something rather than being a fresh string every time.
  const [pendingKey, setPendingKey] = useState<string | null>(null);

  const inserted = players.find((player) => player.id === insertedId) ?? null;
  const payee = players.find((player) => player.id === payeeId) ?? null;
  const amount = amountFrom(digits);

  /** A new intent: nothing pending, nothing failed, and a new key next time. */
  function resetIntent() {
    setPendingKey(null);
    setFailure(null);
  }

  function chooseCard(playerId: string) {
    if (busy !== null) return;
    resetIntent();

    if (choosingPayee) {
      setPayeeId(playerId);
      return;
    }

    // Tapping the inserted card again takes it out, as the slot does.
    if (playerId === insertedId) {
      setInsertedId(null);
      setDigits("");
      return;
    }

    setInsertedId(playerId);
    setDigits("");
    setChoosingPayee(false);
    setPayeeId(null);
  }

  function changeDigits(next: string) {
    resetIntent();
    setDigits(next);
  }

  async function pay(action: Action) {
    if (busy !== null || inserted === null || amount <= 0) return;

    let body: PaymentBody;
    if (action === "pay-player") {
      if (payee === null) return;
      body = { kind: "pay_player", fromPlayerId: inserted.id, toPlayerId: payee.id, amount };
    } else if (action === "pay-in") {
      // The bank pays the player (§2 step 8): the money's other end is the bank,
      // so there is no payer to name.
      body = { kind: "pay_in", toPlayerId: inserted.id, amount };
    } else {
      // The player pays the bank (§2 step 7): no payee to name.
      body = { kind: "pay_bank", fromPlayerId: inserted.id, amount };
    }

    const key = pendingKey ?? crypto.randomUUID();
    setPendingKey(key);
    setBusy(action);
    setFailure(null);

    try {
      await callApi<TransactionResult>(`/api/games/${game.game.id}/transactions`, {
        method: "POST",
        body: { ...body, idempotencyKey: key },
      });

      // Done: the unit is empty again, and the balances are read afresh rather
      // than adjusted here — §7's view is the only place a balance comes from.
      setDigits("");
      setChoosingPayee(false);
      setPayeeId(null);
      setPendingKey(null);
      onChanged();
    } catch (error) {
      setFailure(messageFor(error));
    } finally {
      setBusy(null);
    }
  }

  /**
   * Why a button cannot be pressed, said rather than left to be guessed.
   *
   * Once the banker is choosing a payee, §2 step 9 finishes with PAY IN — so the
   * other two buttons wait, and PAY IN waits for the payee.
   */
  function blockedBecause(action: Action): string | null {
    if (busy !== null) return "Working…";
    if (inserted === null) return "Tap a card to put it in the slot.";
    if (amount <= 0) return "Key in an amount.";
    if (!choosingPayee) return null;
    if (action !== "pay-in") return "Tap the player being paid, then press PAY IN.";
    if (payee === null) return "Tap the player being paid.";
    return null;
  }

  const payInBlocked = blockedBecause("pay-in");

  return (
    <section className="mx-auto flex w-full max-w-2xl flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <h1 className="truncate font-sans text-xl font-semibold text-text">The bank</h1>
          <span className="text-xs text-text-dim">
            {game.game.name} · {game.game.board_set.toUpperCase()} ({symbol})
          </span>
        </div>
        <Button asChild variant="ghost">
          <Link href={`/games/${game.game.id}`}>Back to the table</Link>
        </Button>
      </div>

      <CardSlot
        players={players.map((player) => ({
          id: player.id,
          name: player.name,
          token: player.token,
          colour: player.colour,
          balance: player.balance,
          bankrupt: player.status === "bankrupt",
        }))}
        currencySymbol={symbol}
        insertedPlayerId={choosingPayee ? payeeId : insertedId}
        onInsert={chooseCard}
      />

      <Panel className="flex flex-col gap-3 p-4">
        {inserted === null ? (
          <p className="text-sm text-text-dim">
            {choosingPayee ? "Tap the player being paid." : "Tap a card to put it in the slot."}
          </p>
        ) : (
          <LcdDisplay
            label={choosingPayee ? `Paying from ${inserted.name}` : inserted.name}
            amount={inserted.balance}
            currencySymbol={symbol}
          />
        )}

        {choosingPayee && payee !== null ? (
          <LcdDisplay label="Paying" amount={payee.balance} currencySymbol={symbol} />
        ) : null}

        <LcdDisplay label="Amount" amount={amount} currencySymbol={symbol} />

        {failure !== null ? (
          <p role="alert" className="text-sm text-lcd-alert">
            {failure}
          </p>
        ) : null}
      </Panel>

      <Keypad digits={digits} onChange={changeDigits} disabled={busy !== null} />

      <div className="flex flex-col gap-2">
        <Button
          type="button"
          size="key"
          variant="pay-in"
          disabled={payInBlocked !== null || busy !== null}
          onClick={() => void pay(choosingPayee ? "pay-player" : "pay-in")}
        >
          {busy === "pay-player" || busy === "pay-in" ? "Working…" : "PAY IN"}
        </Button>

        <Button
          type="button"
          size="key"
          variant="pay-bank"
          disabled={blockedBecause("pay-bank") !== null || busy !== null}
          onClick={() => void pay("pay-bank")}
        >
          {busy === "pay-bank" ? "Working…" : "PAY BANK"}
        </Button>

        <Button
          type="button"
          size="key"
          variant="pay-player"
          disabled={blockedBecause("pay-player") !== null || busy !== null}
          onClick={() => {
            resetIntent();
            setChoosingPayee(true);
            setPayeeId(null);
          }}
        >
          PAY ANOTHER PLAYER
        </Button>

        {choosingPayee ? (
          <div className="flex flex-wrap items-center gap-3">
            <Button
              type="button"
              variant="outline"
              disabled={busy !== null}
              onClick={() => {
                resetIntent();
                setChoosingPayee(false);
                setPayeeId(null);
              }}
            >
              Cancel
            </Button>
            <span role="status" className="text-xs text-text-dim">
              {payee === null
                ? "Which player is being paid?"
                : `${inserted?.name ?? "The payer"} pays ${payee.name}. Press PAY IN to record it.`}
            </span>
          </div>
        ) : (
          <span role="status" className="text-xs text-text-dim">
            {payInBlocked ?? "Ready."}
          </span>
        )}
      </div>
    </section>
  );
}
