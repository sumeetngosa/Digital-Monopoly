"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ApiError, callApi } from "@/components/api-client";
import { Button } from "@/components/ui/button";
import { Panel } from "@/components/ui/panel";
import { APP_NAME } from "@/lib/app-config";
import type { GameListItem } from "@/lib/types";

/**
 * §2 step 2: the banker signs in and lands here — their past games, newest
 * first, and a way to start another.
 *
 * The screen reads §8's `GET /api/games`, which returns the host's games already
 * ordered by last activity (§6.2), so nothing is sorted here.
 *
 * Three states, and the failure one shows the server's own message: it is
 * written for the person at the table, so paraphrasing it would only lose
 * information.
 */
type Screen =
  | { state: "loading" }
  | { state: "ready"; games: GameListItem[] }
  | { state: "failed"; message: string };

function messageFor(error: unknown): string {
  return error instanceof ApiError ? error.message : "Something went wrong.";
}

export default function GamesPage() {
  const [screen, setScreen] = useState<Screen>({ state: "loading" });
  // Bumped to ask for the games again, which re-runs the effect below without
  // duplicating its fetch in the retry handler.
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    // `live` stops a slow answer landing after the screen has gone.
    let live = true;

    void (async () => {
      try {
        const games = await callApi<GameListItem[]>("/api/games");
        if (live) setScreen({ state: "ready", games });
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

  return (
    <section className="mx-auto flex w-full max-w-2xl flex-col gap-6">
      <div className="flex items-center justify-between gap-3">
        <h1 className="font-sans text-xl font-semibold text-text">Games</h1>
        <Button asChild variant="default">
          <Link href="/games/new">New game</Link>
        </Button>
      </div>

      {screen.state === "loading" ? (
        <Panel className="p-6 text-sm text-text-dim">Loading your games…</Panel>
      ) : null}

      {screen.state === "failed" ? (
        <Panel className="flex flex-col items-start gap-3 p-6">
          <p role="alert" className="text-sm text-lcd-alert">
            {screen.message}
          </p>
          <Button type="button" variant="outline" onClick={retry}>
            Try again
          </Button>
        </Panel>
      ) : null}

      {screen.state === "ready" && screen.games.length === 0 ? (
        <Panel className="flex flex-col items-start gap-3 p-6">
          <p className="text-sm text-text">
            {APP_NAME} keeps a game night&rsquo;s money: every player&rsquo;s balance and every
            property, in one place, so nobody has to count notes across the table.
          </p>
          <Button asChild size="key" variant="pay-in">
            <Link href="/games/new">New game</Link>
          </Button>
        </Panel>
      ) : null}

      {screen.state === "ready" && screen.games.length > 0 ? (
        <ul className="flex flex-col gap-3">
          {screen.games.map((game) => (
            <li key={game.id}>
              <GameRow game={game} />
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

/**
 * One game in the list: what §2 step 2 asks for — name, board set, player count
 * and when it was last played — and the way back into it.
 *
 * A game still in `setup` resumes into Setup, because that is the screen with
 * something left to do; one that is `active` or `ended` resumes into the table.
 */
function GameRow({ game }: { game: GameListItem }) {
  const destination = game.status === "setup" ? `/games/${game.id}/setup` : `/games/${game.id}`;

  return (
    <Panel className="flex flex-wrap items-center justify-between gap-3 p-4">
      <div className="flex min-w-0 flex-col gap-1">
        <span className="truncate font-sans text-base font-medium text-text">{game.name}</span>
        <span className="text-xs text-text-dim">
          {game.board_set.toUpperCase()} ({game.currency_symbol}) ·{" "}
          {game.player_count === 1 ? "1 player" : `${game.player_count} players`} ·{" "}
          {lastPlayed(game.updated_at)}
        </span>
        <span className="text-xs text-text-dim">{statusLabel(game.status)}</span>
      </div>
      <Button asChild variant="outline">
        <Link href={destination}>{game.status === "setup" ? "Set up" : "Open"}</Link>
      </Button>
    </Panel>
  );
}

function statusLabel(status: GameListItem["status"]): string {
  if (status === "setup") return "Not started";
  if (status === "active") return "In play";
  return "Finished";
}

/**
 * "Last played" is the row's `updated_at`: it is the only thing that moves when
 * a game is touched, and §6.2 orders the list by it.
 *
 * Formatted here rather than in a shared helper because it is presentation, not
 * a rule — no balance and no price is involved. The date is read after the
 * fetch, so it is never rendered on the server and cannot disagree with the
 * browser about a timezone.
 */
function lastPlayed(isoTimestamp: string): string {
  const at = new Date(isoTimestamp);
  if (Number.isNaN(at.getTime())) return "an unknown time";

  return at.toLocaleString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}
