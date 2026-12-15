"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { ApiError, callApi } from "@/components/api-client";
import { CardSlot } from "@/components/card-slot";
import { Keypad, amountFrom } from "@/components/keypad";
import { LcdDisplay } from "@/components/lcd-display";
import { ScreenHeading } from "@/components/screen-heading";
import { Button } from "@/components/ui/button";
import { Panel } from "@/components/ui/panel";
import { formatMoney } from "@/lib/money";
import { playSound } from "@/lib/sound";
import type {
  CollectRequest,
  CreateTransactionRequest,
  GameDetail,
  TransactionResult,
} from "@/lib/types";

/** What the unit is doing. §6.4's flows, and §2 step 10's is the one with steps. */
type Mode = "idle" | "payee" | "collect";

/** The three single writes, plus §2 step 10's batch. */
type Write = "pay-in" | "pay-bank" | "pay-player" | "collect";

/** The body §8 wants, before the key is attached. */
type PaymentBody = Omit<CreateTransactionRequest, "idempotencyKey">;

/** One payer in a collect: who paid, and how much, in minor units. */
type Payer = { playerId: string; amount: number };

type Screen =
  | { state: "loading" }
  | { state: "ready"; game: GameDetail }
  | { state: "failed"; message: string };

function messageFor(error: unknown): string {
  return error instanceof ApiError ? error.message : "Something went wrong.";
}

/**
 * §6.4's banking unit: the card slot, the keypad and the buttons.
 *
 * The screen holds what a banker has in front of them — a card in the slot, an
 * amount on the keypad, and whatever the current flow has accumulated. §2 steps
 * 7–10 are the shapes that produces:
 *
 * - **Paying another player is two steps.** The payer's card, the amount, PAY
 *   ANOTHER PLAYER, then the payee's card, then PAY IN. Building it as one step
 *   would move money to the wrong person and look correct while doing it.
 * - **Collect is a running total.** Each payer's card and amount is added with
 *   PAY ANOTHER PLAYER, the display shows the total as it grows, and the
 *   collector's card plus PAY IN sends the whole batch once.
 *
 * §2 step 15's below-zero case is the other thing to get right: a payment that
 * would take a player under zero **warns and then goes through**. It is not a
 * refusal, and a confirmation that blocked it would look reasonable and be
 * wrong.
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
      <section className="mx-auto flex w-full max-w-2xl flex-col gap-6">
        <ScreenHeading
          title="The bank"
          backHref={`/games/${id}`}
          backLabel="Back to the table"
        />
        <Panel className="p-6 text-sm text-text-dim">Loading the unit…</Panel>
      </section>
    );
  }

  if (screen.state === "failed") {
    return (
      <section className="mx-auto flex w-full max-w-2xl flex-col gap-6">
        <ScreenHeading
          title="The bank"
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

  // §2 step 17 / §9 rule 21: an ended game is frozen. A direct URL to the unit
  // gets the frozen message instead of the keypad, because there is no write
  // this screen may make. The ledger stays readable.
  if (screen.game.game.status !== "active") {
    const ended = screen.game.game.status === "ended";

    return (
      <section className="mx-auto w-full max-w-2xl">
        <Panel className="flex flex-col items-start gap-3 p-6">
          <p className="text-sm text-text">
            {ended
              ? "This game has ended, so the banking unit is closed. The ledger stays readable in History."
              : "This game has not started yet, so the banking unit is closed."}
          </p>
          <Button asChild variant="outline">
            <Link href={`/games/${screen.game.game.id}`}>Back to the table</Link>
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
  const [mode, setMode] = useState<Mode>("idle");
  const [payeeId, setPayeeId] = useState<string | null>(null);
  const [payers, setPayers] = useState<Payer[]>([]);
  const [busy, setBusy] = useState<Write | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  // §2 step 15: a payment that would take a player below zero is warned about
  // and then allowed. This holds the write that is waiting for a yes.
  const [warning, setWarning] = useState<{ message: string; write: Write } | null>(null);
  // One key per intent: made when the banker first presses a pay button, kept
  // through a retry so a second attempt cannot charge twice, and dropped the
  // moment the intent changes. §9 requires the key; this is what makes it mean
  // something rather than being a fresh string every time.
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  // A second tap inside the same tick, before `busy` has re-rendered, must not
  // send a second write. The key already makes it one row; this stops the call.
  const inFlight = useRef(false);

  const inserted = players.find((player) => player.id === insertedId) ?? null;
  const payee = players.find((player) => player.id === payeeId) ?? null;
  const amount = amountFrom(digits);
  const collected = payers.reduce((total, payer) => total + payer.amount, 0);

  function nameOf(playerId: string | null): string {
    return players.find((player) => player.id === playerId)?.name ?? "that player";
  }

  function balanceOf(playerId: string): number {
    return players.find((player) => player.id === playerId)?.balance ?? 0;
  }

  /** A new intent: nothing pending, nothing failed, and a new key next time. */
  function resetIntent() {
    setPendingKey(null);
    setFailure(null);
    setWarning(null);
  }

  function chooseCard(playerId: string) {
    if (busy !== null) return;
    resetIntent();

    if (mode === "payee") {
      setPayeeId(playerId);
      return;
    }

    // In a collect every tapped card is a candidate — the payer for the next
    // amount, or the collector when PAY IN is pressed. The button decides which,
    // which is what §2 step 10 describes.
    if (mode === "collect") {
      setInsertedId(playerId);
      return;
    }

    if (playerId === insertedId) {
      setInsertedId(null);
      setDigits("");
      return;
    }

    setInsertedId(playerId);
    setDigits("");
  }

  function changeDigits(next: string) {
    resetIntent();
    setDigits(next);
  }

  /**
   * The shortfall for a write, if it would take anybody below zero.
   *
   * §2 step 15: the unit says how short the payment is and what the balance
   * would become, and the banker decides. Nothing is refused here — this only
   * produces the sentence.
   */
  function shortfallFor(write: Write): string | null {
    const debits: Payer[] =
      write === "collect"
        ? payers
        : write === "pay-in" || inserted === null
          ? []
          : [{ playerId: inserted.id, amount }];

    const short = debits
      .map((debit) => ({
        name: nameOf(debit.playerId),
        short: debit.amount - balanceOf(debit.playerId),
        after: balanceOf(debit.playerId) - debit.amount,
      }))
      .filter((entry) => entry.short > 0);

    if (short.length === 0) return null;

    return short
      .map(
        (entry) =>
          `${entry.name} is ${formatMoney(entry.short, symbol)} short — balance will be ${formatMoney(entry.after, symbol)}`,
      )
      .join(". ");
  }

  async function send(write: Write) {
    if (inFlight.current || busy !== null) return;

    const key = pendingKey ?? crypto.randomUUID();
    inFlight.current = true;
    setPendingKey(key);
    setBusy(write);
    setFailure(null);
    setWarning(null);

    try {
      if (write === "collect") {
        if (inserted === null || payers.length === 0) return;

        const body: CollectRequest = {
          collectorPlayerId: inserted.id,
          payers,
          idempotencyKey: key,
        };
        await callApi<TransactionResult>(`/api/games/${game.game.id}/collect`, {
          method: "POST",
          body,
        });

        playSound("collect");
        setStatus(
          `${nameOf(inserted.id)} collected ${formatMoney(collected, symbol)} from ${
            payers.length === 1 ? nameOf(payers[0].playerId) : `${payers.length} players`
          }.`,
        );
        setPayers([]);
      } else {
        if (inserted === null || amount <= 0) return;

        let body: PaymentBody;
        if (write === "pay-player") {
          if (payee === null) return;
          body = { kind: "pay_player", fromPlayerId: inserted.id, toPlayerId: payee.id, amount };
        } else if (write === "pay-in") {
          // The bank pays the player (§2 step 8): the money's other end is the
          // bank, so there is no payer to name.
          body = { kind: "pay_in", toPlayerId: inserted.id, amount };
        } else {
          // The player pays the bank (§2 step 7): no payee to name.
          body = { kind: "pay_bank", fromPlayerId: inserted.id, amount };
        }

        await callApi<TransactionResult>(`/api/games/${game.game.id}/transactions`, {
          method: "POST",
          body: { ...body, idempotencyKey: key },
        });

        // §6.10: money coming in rises, a payment is flat. The sentence below
        // says the same thing, so a muted unit loses nothing.
        playSound(write === "pay-in" ? "pay-in" : "payment");
        setStatus(
          write === "pay-in"
            ? `The bank paid ${nameOf(inserted.id)} ${formatMoney(amount, symbol)}.`
            : write === "pay-bank"
              ? `${nameOf(inserted.id)} paid the bank ${formatMoney(amount, symbol)}.`
              : `${nameOf(inserted.id)} paid ${nameOf(payee?.id ?? null)} ${formatMoney(amount, symbol)}.`,
        );
      }

      setDigits("");
      setMode("idle");
      setPayeeId(null);
      setPendingKey(null);
      onChanged();
    } catch (error) {
      // §6.10's buzz, with the server's own sentence beside it. A refusal is
      // never only a noise.
      playSound("error");
      setFailure(messageFor(error));
    } finally {
      setBusy(null);
      inFlight.current = false;
    }
  }

  /** Run a write, or ask first if it would take somebody below zero. */
  function attempt(write: Write) {
    if (busy !== null) return;

    const shortfall = shortfallFor(write);
    if (shortfall !== null) {
      setWarning({ message: shortfall, write });
      return;
    }

    void send(write);
  }

  /** Why a button cannot be pressed, said rather than left to be guessed. */
  function blockedBecause(write: Write): string | null {
    if (busy !== null) return "Working…";
    if (warning !== null) return "Confirm the shortfall first.";

    if (mode === "collect") {
      // §2 step 10: PAY ANOTHER PLAYER adds the payer in front of you, and PAY
      // IN finishes the batch with the card in the slot as the collector.
      if (write === "pay-player") {
        if (inserted === null) return "Tap a payer's card.";
        if (amount <= 0) return "Key in an amount.";
        return null;
      }
      if (write === "collect") {
        if (payers.length === 0) return "Add a payer first.";
        if (inserted === null) return "Tap the collecting player's card.";
        return null;
      }
      return "Add payers with PAY ANOTHER PLAYER, then PAY IN.";
    }

    if (write === "collect") return "Press Collect to start one.";
    if (inserted === null) return "Tap a card to put it in the slot.";
    if (amount <= 0) return "Key in an amount.";

    if (mode === "payee") {
      if (write !== "pay-player") return "Tap the player being paid, then press PAY IN.";
      if (payee === null) return "Tap the player being paid.";
    }

    return null;
  }

  /** What the display is showing, and what to call it. */
  // §13 puts "the amount on the display": the figure being keyed is the primary
  // one, and the inserted player's balance is the line beneath it.
  const display =
    warning !== null
      ? { label: "Shortfall", amount: collected }
      : mode === "collect"
        ? {
            label: inserted === null ? "Collected so far" : `Collecting into ${inserted.name}`,
            amount: collected,
          }
        : { label: inserted === null ? "Amount" : `Amount for ${inserted.name}`, amount };

  // The write behind PAY IN depends on the flow: a collect's batch, a payee
  // transfer, or the bank paying the player.
  const payInWrite: Write =
    mode === "collect" ? "collect" : mode === "payee" ? "pay-player" : "pay-in";
  const payInBlocked = blockedBecause(payInWrite);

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
        insertedPlayerId={mode === "payee" ? payeeId : insertedId}
        onInsert={chooseCard}
      />

      <Panel className="flex flex-col gap-3 p-4">
        <LcdDisplay label={display.label} amount={display.amount} currencySymbol={symbol} />

        {inserted !== null ? (
          <LcdDisplay
            label={`${inserted.name} · balance`}
            amount={inserted.balance}
            currencySymbol={symbol}
            className="py-2"
          />
        ) : null}

        {mode === "collect" && payers.length > 0 ? (
          <ul className="flex flex-col gap-1">
            {payers.map((payer) => (
              <li key={payer.playerId} className="flex justify-between text-xs text-text-dim">
                <span>{nameOf(payer.playerId)}</span>
                <span className="font-mono tabular-nums">{formatMoney(payer.amount, symbol)}</span>
              </li>
            ))}
          </ul>
        ) : null}

        {warning !== null ? (
          <div className="flex flex-col gap-2">
            <p role="alert" className="text-sm text-lcd-alert">
              {warning.message}
            </p>
            <div className="flex flex-wrap gap-3">
              <Button
                type="button"
                variant="destructive"
                disabled={busy !== null}
                onClick={() => void send(warning.write)}
              >
                Go ahead
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={busy !== null}
                onClick={() => setWarning(null)}
              >
                Cancel
              </Button>
            </div>
          </div>
        ) : null}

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
      </Panel>

      <Keypad digits={digits} onChange={changeDigits} disabled={busy !== null} />

      <div className="flex flex-col gap-2">
        <Button
          type="button"
          size="key"
          variant="pay-in"
          disabled={payInBlocked !== null || busy !== null}
          onClick={() => attempt(payInWrite)}
        >
          {busy === "pay-in" || busy === "pay-player" || busy === "collect" ? "Working…" : "PAY IN"}
        </Button>

        <Button
          type="button"
          size="key"
          variant="pay-bank"
          disabled={blockedBecause("pay-bank") !== null || busy !== null}
          onClick={() => attempt("pay-bank")}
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

            if (mode === "collect") {
              // §2 step 10: this payer is done, and the total grows.
              if (inserted === null || amount <= 0) return;
              setPayers((current) => [
                ...current.filter((payer) => payer.playerId !== inserted.id),
                { playerId: inserted.id, amount },
              ]);
              setInsertedId(null);
              setDigits("");
              return;
            }

            setMode("payee");
            setPayeeId(null);
          }}
        >
          PAY ANOTHER PLAYER
        </Button>

        <div className="flex flex-wrap items-center gap-3">
          <Button
            type="button"
            variant={mode === "collect" ? "outline" : "default"}
            disabled={busy !== null}
            onClick={() => {
              resetIntent();

              if (mode === "collect") {
                setMode("idle");
                setPayers([]);
                setInsertedId(null);
                setDigits("");
                return;
              }

              setMode("collect");
              setPayers([]);
              setPayeeId(null);
              setInsertedId(null);
              setDigits("");
            }}
          >
            {mode === "collect" ? "Cancel collect" : "Collect"}
          </Button>

          {mode === "payee" ? (
            <Button
              type="button"
              variant="outline"
              disabled={busy !== null}
              onClick={() => {
                resetIntent();
                setMode("idle");
                setPayeeId(null);
              }}
            >
              Cancel
            </Button>
          ) : null}
        </div>

        <span role="status" className="text-xs text-text-dim">
          {warning !== null
            ? "Press Go ahead to let the payment through, or Cancel to change it."
            : mode === "collect"
              ? payers.length === 0
                ? "Add a payer first: tap a payer's card, key the amount, then PAY ANOTHER PLAYER."
                : `${payers.length} ${payers.length === 1 ? "payer" : "payers"} so far, ${formatMoney(collected, symbol)}. Tap the collecting player's card and press PAY IN once.`
              : mode === "payee"
                ? payee === null
                  ? "Which player is being paid?"
                  : `${inserted?.name ?? "The payer"} pays ${payee.name}. Press PAY IN to record it.`
                : (blockedBecause("pay-bank") ?? "Ready.")}
        </span>
      </div>
    </section>
  );
}
