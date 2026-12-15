"use client";

import { useRef, useState } from "react";
import { ApiError, callApi } from "@/components/api-client";
import {
  PlayerColourPicker,
  PLAYER_COLOUR_TOKENS,
  colourValue,
  type PlayerColourToken,
} from "@/components/player-colour-picker";
import { StartingBalanceField } from "@/components/starting-balance-field";
import { Button } from "@/components/ui/button";
import { Panel } from "@/components/ui/panel";
import { GAME_MESSAGES, normalisePlayerName } from "@/lib/games";
import type { GameStatus, PlayerCard } from "@/lib/types";

/**
 * P6P-T02: §6.3's **rename, recolour and remove**, the three player writes the
 * Setup screen did not offer. Each one has the three states CLAUDE.md requires:
 * a disabled state whose reason is written beside it, a loading state on the
 * button, and a failure state that prints the route's own sentence and leaves
 * the control usable for a retry.
 *
 * **The write is one PATCH or DELETE** (§8). The colour travels as the hex the
 * stylesheet resolved, because §7 stores a hex; the panel shows the palette by
 * name, so nothing here carries meaning by colour alone.
 *
 * **One press is one write.** The buttons disable while a request is out, and a
 * ref closes the same-tick double tap that a render has not seen yet — the same
 * guard the money screens use.
 */

type Busy = "save" | "remove" | null;

function messageFor(error: unknown): string {
  return error instanceof ApiError
    ? error.message
    : "The app could not reach the server. Check the connection and try again.";
}

/** Which §13 palette token a stored hex is, so the picker opens on the current colour. */
function tokenForColour(hex: string): PlayerColourToken | null {
  const wanted = hex.trim().toLowerCase();

  for (const token of PLAYER_COLOUR_TOKENS) {
    if (colourValue(token)?.toLowerCase() === wanted) return token;
  }

  return null;
}

type PlayerEditorProps = {
  player: PlayerCard;
  gameStatus: GameStatus;
  /** The other players' names, for the duplicate check §7 enforces. */
  otherNames: string[];
  /** The game's currency symbol, read from the game row (§7). */
  currencySymbol: string;
  /** Re-read the game after a write, so the row is the server's. */
  onChanged: () => void;
};

export function PlayerEditor({
  player,
  gameStatus,
  otherNames,
  currencySymbol,
  onChanged,
}: PlayerEditorProps) {
  const [editing, setEditing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [name, setName] = useState(player.name);
  const [colour, setColour] = useState<PlayerColourToken | null>(() =>
    tokenForColour(player.colour),
  );
  const [busy, setBusy] = useState<Busy>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const inFlight = useRef(false);

  const started = gameStatus !== "setup";
  const trimmed = name.trim();
  const duplicate = trimmed !== "" && otherNames.includes(trimmed);

  const colourHex = colour === null ? null : colourValue(colour);
  const colourChanged =
    colourHex !== null && colourHex.toLowerCase() !== player.colour.toLowerCase();

  function saveBlockedBecause(): string | null {
    if (started) return "The game has already started, so the table is fixed.";
    if (busy !== null) return "Working…";
    if (normalisePlayerName(name) === null) return GAME_MESSAGES.playerNameInvalid;
    if (duplicate) return GAME_MESSAGES.playerNameTaken;
    if (colour === null) return "Choose a colour.";
    if (colourHex === null) return "The colours have not loaded yet.";
    if (trimmed === player.name && !colourChanged) return "Nothing has changed.";
    return null;
  }

  const saveBlocked = saveBlockedBecause();

  async function save() {
    if (inFlight.current || saveBlocked !== null || colourHex === null) return;

    inFlight.current = true;
    setBusy("save");
    setFailure(null);
    setStatus(null);

    try {
      await callApi(`/api/players/${player.id}`, {
        method: "PATCH",
        body: { name: trimmed, colour: colourHex },
      });
      setEditing(false);
      setStatus("Saved.");
      onChanged();
    } catch (error) {
      setFailure(messageFor(error));
    } finally {
      setBusy(null);
      inFlight.current = false;
    }
  }

  function removeBlockedBecause(): string | null {
    if (started) return "The game has already started, so the table is fixed.";
    if (busy !== null) return "Working…";
    return null;
  }

  const removeBlocked = removeBlockedBecause();

  async function remove() {
    if (inFlight.current || removeBlocked !== null) return;

    inFlight.current = true;
    setBusy("remove");
    setFailure(null);
    setStatus(null);

    try {
      await callApi(`/api/players/${player.id}`, { method: "DELETE" });
      setRemoving(false);
      setStatus(`${player.name} was removed.`);
      onChanged();
    } catch (error) {
      setFailure(messageFor(error));
    } finally {
      setBusy(null);
      inFlight.current = false;
    }
  }

  function startEditing() {
    setName(player.name);
    setColour(tokenForColour(player.colour));
    setFailure(null);
    setStatus(null);
    setRemoving(false);
    setEditing(true);
  }

  function startRemoving() {
    setFailure(null);
    setStatus(null);
    setEditing(false);
    setRemoving(true);
  }

  function cancel() {
    setEditing(false);
    setRemoving(false);
    setFailure(null);
  }

  return (
    <Panel className="flex flex-col gap-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <span
            aria-hidden="true"
            className="size-4 shrink-0 rounded-key border border-unit-edge"
            style={{ backgroundColor: player.colour }}
          />
          <span className="flex min-w-0 flex-col gap-1">
            <span className="truncate font-sans text-sm font-medium text-text">{player.name}</span>
            <span className="text-xs text-text-dim">{player.token}</span>
          </span>
        </div>
        <StartingBalanceField
          // Keyed on the stored balance so a reload after a save shows the
          // server's number rather than the one that was typed.
          key={`${player.id}-${player.starting_balance}`}
          playerId={player.id}
          amount={player.starting_balance}
          currencySymbol={currencySymbol}
          disabled={started}
          onSaved={onChanged}
        />
      </div>

      {editing ? (
        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-2">
            <label htmlFor={`player-name-${player.id}`} className="text-xs text-text-dim">
              Name
            </label>
            <input
              id={`player-name-${player.id}`}
              value={name}
              maxLength={24}
              disabled={busy !== null}
              onChange={(event) => setName(event.target.value)}
              className="min-h-11 rounded-key border border-unit-edge bg-unit-body px-3 text-sm text-text outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-lcd-digit"
            />
          </div>

          <PlayerColourPicker value={colour} onChange={setColour} disabled={busy !== null} />

          <div className="flex flex-wrap items-center gap-3">
            <Button
              type="button"
              variant="pay-in"
              disabled={saveBlocked !== null || busy !== null}
              onClick={() => void save()}
            >
              {busy === "save" ? "Saving…" : "Save changes"}
            </Button>
            <Button type="button" variant="ghost" disabled={busy !== null} onClick={cancel}>
              Cancel
            </Button>
            {saveBlocked !== null ? (
              <span role="status" className="text-xs text-text-dim">
                {saveBlocked}
              </span>
            ) : null}
          </div>
        </div>
      ) : removing ? (
        <div className="flex flex-col gap-2">
          <p className="text-sm text-text">
            Remove {player.name}? They will no longer be at the table.
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <Button
              type="button"
              variant="destructive"
              disabled={removeBlocked !== null || busy !== null}
              onClick={() => void remove()}
            >
              {busy === "remove" ? "Removing…" : "Remove"}
            </Button>
            <Button type="button" variant="ghost" disabled={busy !== null} onClick={cancel}>
              Cancel
            </Button>
            {removeBlocked !== null ? (
              <span role="status" className="text-xs text-text-dim">
                {removeBlocked}
              </span>
            ) : null}
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          <Button
            type="button"
            variant="outline"
            disabled={started}
            aria-label={`Edit ${player.name}`}
            onClick={startEditing}
          >
            Edit
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={started}
            aria-label={`Remove ${player.name}`}
            onClick={startRemoving}
          >
            Remove
          </Button>
          {started ? (
            <span role="status" className="text-xs text-text-dim">
              The game has already started, so the table is fixed.
            </span>
          ) : null}
        </div>
      )}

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
  );
}
