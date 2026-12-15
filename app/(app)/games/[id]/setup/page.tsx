"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { ApiError, callApi } from "@/components/api-client";
import {
  PlayerColourPicker,
  colourValue,
  type PlayerColourToken,
} from "@/components/player-colour-picker";
import { PlayerEditor } from "@/components/player-editor";
import { ScreenHeading } from "@/components/screen-heading";
import { TokenPicker, type PlayerToken } from "@/components/token-picker";
import { Button } from "@/components/ui/button";
import { Panel } from "@/components/ui/panel";
import { GAME_MESSAGES } from "@/lib/games";
import type { GameDetail } from "@/lib/types";

/** §6.3, §7: a name is at most 24 characters. */
const MAX_NAME = 24;

/** §6.3: "the eighth player fills the table". */
const TABLE_SIZE = 8;

type Screen =
  | { state: "loading" }
  | { state: "ready"; game: GameDetail }
  | { state: "failed"; message: string };

function messageFor(error: unknown): string {
  return error instanceof ApiError ? error.message : "Something went wrong.";
}

/**
 * §2 step 4: the banker adds players before the game starts.
 *
 * Reads §8's `GET /api/games/[id]` and writes through
 * `POST /api/games/[id]/players` and `PATCH /api/games/[id]`. The game's own
 * `currency_symbol` comes from that read, so no currency symbol is written into
 * source anywhere.
 */
export default function SetupPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const [screen, setScreen] = useState<Screen>({ state: "loading" });
  // Bumped to read the game again. Adding a player bumps it without dropping
  // back to "loading", so the table does not flash away under the banker.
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
        <ScreenHeading title="Setup" backHref="/games" backLabel="Back to games" />
        <Panel className="p-6 text-sm text-text-dim">Loading the table…</Panel>
      </section>
    );
  }

  if (screen.state === "failed") {
    return (
      <section className="mx-auto flex w-full max-w-2xl flex-col gap-6">
        <ScreenHeading title="Setup" backHref="/games" backLabel="Back to games" />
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

  return (
    <Setup
      game={screen.game}
      onReload={reload}
      onStarted={() => router.push(`/games/${id}`)}
    />
  );
}

function Setup({
  game,
  onReload,
  onStarted,
}: {
  game: GameDetail;
  onReload: () => void;
  onStarted: () => void;
}) {
  const players = game.players;
  const tableFull = players.length >= TABLE_SIZE;
  const started = game.game.status !== "setup";

  const [name, setName] = useState("");
  const [token, setToken] = useState<PlayerToken | null>(null);
  const [colour, setColour] = useState<PlayerColourToken | null>(null);
  const [busy, setBusy] = useState<"add" | "start" | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  // One write at a time, closed on the same tick: a second tap that lands
  // before React has re-rendered must not add twice or start twice.
  const writeInFlight = useRef(false);

  const trimmedName = name.trim();
  const takenTokens = players.map((player) => player.token);
  const duplicate = players.some((player) => player.name === trimmedName);

  /**
   * Why the Add button cannot be pressed, in the order a banker would want to
   * hear it. Every disabled control says why rather than going quiet.
   *
   * The duplicate check matches what the server enforces — §7's
   * `unique (game_id, name)` on the trimmed name — rather than inventing a
   * stricter rule here, because a UI that refuses what the API would accept is
   * a UI that lies about the contract.
   */
  function addBlockedBecause(): string | null {
    if (started) return "The game has already started, so the table is fixed.";
    if (tableFull) return "The board has eight tokens.";
    if (trimmedName.length === 0) return "Give the player a name.";
    // §7's unique name, in the route's own words (lib/games.ts) rather than a
    // second sentence invented here.
    if (duplicate) return GAME_MESSAGES.playerNameTaken;
    if (token === null) return "Choose a token.";
    if (colour === null) return "Choose a colour.";
    if (colourValue(colour) === null) return "The colours have not loaded yet.";
    return null;
  }

  const addBlocked = addBlockedBecause();

  /**
   * Why **Start game** cannot be pressed. The button used to go quietly
   * disabled; CLAUDE.md asks for the reason in words beside it.
   */
  function startBlockedBecause(): string | null {
    if (started) return "The game has already started.";
    if (players.length === 0) return "Add at least one player first.";
    return null;
  }

  const startBlocked = startBlockedBecause();

  async function addPlayer() {
    // The disabled attribute is the visible guard; this is the one that holds
    // when a second tap lands before React has re-rendered.
    if (writeInFlight.current || busy !== null) return;
    if (addBlocked !== null || token === null || colour === null) return;

    const hex = colourValue(colour);
    if (hex === null) return;

    writeInFlight.current = true;
    setBusy("add");
    setFailure(null);
    try {
      await callApi(`/api/games/${game.game.id}/players`, {
        method: "POST",
        body: { name: trimmedName, token, colour: hex },
      });
      setName("");
      setToken(null);
      setColour(null);
      onReload();
    } catch (error) {
      setFailure(messageFor(error));
    } finally {
      setBusy(null);
      writeInFlight.current = false;
    }
  }

  async function startGame() {
    if (writeInFlight.current || busy !== null) return;

    writeInFlight.current = true;
    setBusy("start");
    setFailure(null);
    try {
      await callApi(`/api/games/${game.game.id}`, {
        method: "PATCH",
        body: { status: "active" },
      });
      onStarted();
    } catch (error) {
      setFailure(messageFor(error));
      setBusy(null);
      writeInFlight.current = false;
    }
  }

  return (
    <section className="mx-auto flex w-full max-w-2xl flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <h1 className="truncate font-sans text-xl font-semibold text-text">{game.game.name}</h1>
          <span className="text-xs text-text-dim">
            Setup · {game.game.board_set.toUpperCase()} ({game.game.currency_symbol}) ·{" "}
            {players.length} of {TABLE_SIZE} seats
          </span>
        </div>
        <div className="flex flex-col items-end gap-1">
          <Button
            type="button"
            size="key"
            variant="pay-in"
            disabled={busy !== null || startBlocked !== null}
            onClick={() => void startGame()}
          >
            {busy === "start" ? "Starting…" : "Start game"}
          </Button>
          {startBlocked !== null ? (
            <span role="status" className="text-xs text-text-dim">
              {startBlocked}
            </span>
          ) : null}
        </div>
      </div>

      {failure !== null ? (
        <Panel className="p-4">
          <p role="alert" className="text-sm text-lcd-alert">
            {failure}
          </p>
        </Panel>
      ) : null}

      <Panel className="flex flex-col gap-4 p-4">
        <h2 className="font-sans text-base font-medium text-text">Add a player</h2>

        <div className="flex flex-col gap-2">
          <label htmlFor="player-name" className="text-xs text-text-dim">
            Name
          </label>
          <input
            id="player-name"
            value={name}
            maxLength={MAX_NAME}
            disabled={busy !== null || started || tableFull}
            onChange={(event) => setName(event.target.value)}
            className="min-h-11 rounded-key border border-unit-edge bg-unit-body px-3 text-sm text-text outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-lcd-digit"
          />
        </div>

        <TokenPicker
          value={token}
          onChange={setToken}
          taken={takenTokens}
          disabled={busy !== null || started || tableFull}
        />

        <PlayerColourPicker
          value={colour}
          onChange={setColour}
          disabled={busy !== null || started || tableFull}
        />

        <div className="flex flex-wrap items-center gap-3">
          <Button
            type="button"
            variant="default"
            disabled={addBlocked !== null || busy !== null}
            onClick={() => void addPlayer()}
          >
            {busy === "add" ? "Adding…" : "Add player"}
          </Button>
          {addBlocked !== null ? (
            <span role="status" className="text-xs text-text-dim">
              {addBlocked}
            </span>
          ) : null}
        </div>
      </Panel>

      {players.length > 0 ? (
        <ul className="flex flex-col gap-3">
          {players.map((player) => (
            <li key={player.id}>
              <PlayerEditor
                player={player}
                gameStatus={game.game.status}
                otherNames={players
                  .filter((candidate) => candidate.id !== player.id)
                  .map((candidate) => candidate.name)}
                currencySymbol={game.game.currency_symbol}
                onChanged={onReload}
              />
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-text-dim">
          Nobody is at the table yet. Add the players before you start the game.
        </p>
      )}

      <div className="flex justify-start">
        <Button asChild variant="ghost">
          <Link href="/games">Back to games</Link>
        </Button>
      </div>
    </section>
  );
}
