"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { ApiError, callApi } from "@/components/api-client";
import { ScreenHeading } from "@/components/screen-heading";
import { Button } from "@/components/ui/button";
import { Panel } from "@/components/ui/panel";
import { CURRENCY_SYMBOLS, formatMoney } from "@/lib/money";
import { BOARD_SETS, type BoardSet, type BoardSpaceRow, type GameRow } from "@/lib/types";

/** §7: a game's name is 1–60 characters. */
const MAX_NAME = 60;

/** §6.7: the first street of either set, and the last. */
const FIRST_STREET = 1;
const LAST_STREET = 39;

type Boards = Partial<Record<BoardSet, BoardSpaceRow[]>>;

type Screen =
  | { state: "loading" }
  | { state: "ready"; boards: Boards }
  | { state: "failed"; message: string };

function messageFor(error: unknown): string {
  return error instanceof ApiError ? error.message : "Something went wrong.";
}

/**
 * §2 step 3: name the game and choose the board set.
 *
 * The price example comes from §8's `GET /api/boards/[set]` rather than from
 * numbers written here: §6.7 says both sets use the same prices, and a literal
 * would drift from `board_spaces` the first time a price was corrected — and
 * nobody would notice, because both numbers would still look plausible.
 *
 * A board that will not load leaves its option without an example rather than
 * blocking the choice: the set is still choosable, and creating the game is what
 * needs the API.
 */
export default function NewGamePage() {
  const [screen, setScreen] = useState<Screen>({ state: "loading" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;

    void (async () => {
      try {
        const loaded = await Promise.all(
          BOARD_SETS.map((set) => callApi<BoardSpaceRow[]>(`/api/boards/${set}`)),
        );
        if (!live) return;

        const boards: Boards = {};
        BOARD_SETS.forEach((set, index) => {
          boards[set] = loaded[index];
        });
        setScreen({ state: "ready", boards });
      } catch (error) {
        if (live) setScreen({ state: "failed", message: messageFor(error) });
      }
    })();

    return () => {
      live = false;
    };
  }, [attempt]);

  const retry = () => {
    setScreen({ state: "loading" });
    setAttempt((count) => count + 1);
  };

  if (screen.state === "loading") {
    return (
      <section className="mx-auto flex w-full max-w-2xl flex-col gap-6">
        <ScreenHeading title="New game" backHref="/games" backLabel="Back to games" />
        <Panel className="p-6 text-sm text-text-dim">Loading the boards…</Panel>
      </section>
    );
  }

  if (screen.state === "failed") {
    return (
      <section className="mx-auto flex w-full max-w-2xl flex-col gap-6">
        <ScreenHeading title="New game" backHref="/games" backLabel="Back to games" />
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

  return <NewGameForm boards={screen.boards} />;
}

function NewGameForm({ boards }: { boards: Boards }) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [boardSet, setBoardSet] = useState<BoardSet | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  // A second tap that lands before the re-render must not create a second game.
  const inFlight = useRef(false);

  const trimmedName = name.trim();

  /** Why the button cannot be pressed, said rather than left to be guessed. */
  function blockedBecause(): string | null {
    if (trimmedName.length === 0) return "Give the game a name.";
    if (boardSet === null) return "Choose a board set.";
    return null;
  }

  const blocked = blockedBecause();

  async function createGame() {
    if (inFlight.current || busy || blocked !== null || boardSet === null) return;

    inFlight.current = true;
    setBusy(true);
    setFailure(null);
    try {
      const game = await callApi<GameRow>("/api/games", {
        method: "POST",
        body: { name: trimmedName, boardSet },
      });
      // §2 step 4: a new game is in `setup`, so Setup is where the banker goes.
      router.push(`/games/${game.id}/setup`);
    } catch (error) {
      setFailure(messageFor(error));
      setBusy(false);
      inFlight.current = false;
    }
  }

  return (
    <section className="mx-auto flex w-full max-w-2xl flex-col gap-6">
      <h1 className="font-sans text-xl font-semibold text-text">New game</h1>

      {failure !== null ? (
        <Panel className="p-4">
          <p role="alert" className="text-sm text-lcd-alert">
            {failure}
          </p>
        </Panel>
      ) : null}

      <Panel className="flex flex-col gap-5 p-4">
        <div className="flex flex-col gap-2">
          <label htmlFor="game-name" className="text-xs text-text-dim">
            Name
          </label>
          <input
            id="game-name"
            value={name}
            maxLength={MAX_NAME}
            disabled={busy}
            onChange={(event) => setName(event.target.value)}
            placeholder="Christmas 2026"
            className="min-h-11 rounded-key border border-unit-edge bg-unit-body px-3 text-sm text-text outline-none placeholder:text-text-dim focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-lcd-digit"
          />
        </div>

        <fieldset className="flex flex-col gap-2" disabled={busy}>
          <legend className="text-xs text-text-dim">Board set</legend>
          <div className="flex flex-col gap-2">
            {BOARD_SETS.map((set) => (
              <BoardSetOption
                key={set}
                set={set}
                spaces={boards[set]}
                chosen={set === boardSet}
                onChoose={() => setBoardSet(set)}
              />
            ))}
          </div>
        </fieldset>

        <div className="flex flex-wrap items-center gap-3">
          <Button
            type="button"
            size="key"
            variant="pay-in"
            disabled={blocked !== null || busy}
            onClick={() => void createGame()}
          >
            {busy ? "Creating…" : "Create game"}
          </Button>
          {blocked !== null ? (
            <span role="status" className="text-xs text-text-dim">
              {blocked}
            </span>
          ) : null}
        </div>
      </Panel>

      <div className="flex justify-start">
        <Button asChild variant="ghost">
          <Link href="/games">Back to games</Link>
        </Button>
      </div>
    </section>
  );
}

/**
 * One set, with a price example so the choice is concrete rather than two
 * letters (§2 step 3). The example is the first street and the last, named and
 * priced from the board itself, in that set's own currency.
 */
function BoardSetOption({
  set,
  spaces,
  chosen,
  onChoose,
}: {
  set: BoardSet;
  spaces?: BoardSpaceRow[];
  chosen: boolean;
  onChoose: () => void;
}) {
  const first = spaces?.find((space) => space.space_index === FIRST_STREET);
  const last = spaces?.find((space) => space.space_index === LAST_STREET);
  const symbol = CURRENCY_SYMBOLS[set];

  const example =
    first?.price != null && last?.price != null
      ? `${first.name} ${formatMoney(first.price, symbol)} → ${last.name} ${formatMoney(last.price, symbol)}`
      : null;

  return (
    <label
      className={
        "flex min-h-11 cursor-pointer flex-col gap-1 rounded-key border p-3 " +
        "focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-lcd-digit " +
        (chosen ? "border-lcd-digit" : "border-unit-edge")
      }
    >
      <input
        type="radio"
        name="board-set"
        value={set}
        checked={chosen}
        onChange={onChoose}
        className="sr-only"
      />
      <span className={chosen ? "text-sm font-medium text-text" : "text-sm text-text-dim"}>
        {set.toUpperCase()} ({symbol})
      </span>
      <span className="text-xs text-text-dim">
        {example ?? "The board has not loaded, so its prices are not shown."}
      </span>
    </label>
  );
}
