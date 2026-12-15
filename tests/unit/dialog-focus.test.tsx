import { cleanup, render, screen } from "@testing-library/react";
import { fireEvent } from "@testing-library/dom";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";

import { BankruptDialog } from "@/components/bankrupt-dialog";
import { EndGameDialog } from "@/components/end-game-dialog";
import type { PlayerCard } from "@/lib/types";

/**
 * P6P-T01, §13's keyboard rules for the two modals: focus moves into a dialog
 * when it opens, Tab cycles inside it and never reaches the table behind the
 * overlay, Escape closes it, and focus goes back to the control that opened it.
 *
 * These are the parts of a modal that a jsdom test can actually pin. Whether the
 * ring is visible is a screenshot's question, not this file's.
 */

afterEach(cleanup);

function person(id: string, name: string, bankrupt = false): PlayerCard {
  return {
    id,
    game_id: "game-1",
    name,
    token: "dog",
    colour: "#45C4C4",
    sort_order: 0,
    starting_balance: 150000,
    status: bankrupt ? "bankrupt" : "active",
    bankrupt_to_player_id: null,
    created_at: "2026-12-15T10:00:00.000Z",
    balance: 150000,
    is_negative: false,
  };
}

function BankruptHarness() {
  const [open, setOpen] = useState(false);
  const alice = person("p1", "Alice");

  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open bankruptcy
      </button>
      <BankruptDialog
        open={open}
        onOpenChange={setOpen}
        player={alice}
        players={[alice, person("p2", "Bob")]}
        holdings={[]}
        currencySymbol="$"
        gameStatus="active"
        busy={false}
        failure={null}
        onConfirm={() => {}}
      />
    </>
  );
}

function EndGameHarness() {
  const [open, setOpen] = useState(false);

  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open end game
      </button>
      <EndGameDialog
        // Alice is out, so the first control in the DOM is disabled; focus must
        // still land on the first control that can take it (Bob).
        players={[person("p1", "Alice", true), person("p2", "Bob")]}
        open={open}
        onOpenChange={setOpen}
        gameStatus="active"
        busy={false}
        failure={null}
        onConfirm={() => {}}
      />
    </>
  );
}

function openFrom(label: string): HTMLElement {
  const trigger = screen.getByRole("button", { name: label });
  trigger.focus();
  fireEvent.click(trigger);
  return trigger;
}

describe("the Bankrupt dialog keeps a keyboard user inside it (§13)", () => {
  it("moves focus to its first control when it opens", () => {
    render(<BankruptHarness />);
    openFrom("Open bankruptcy");

    expect(document.activeElement).toBe(screen.getByRole("button", { name: "The bank" }));
  });

  it("cycles Tab inside the dialog", () => {
    render(<BankruptHarness />);
    openFrom("Open bankruptcy");

    const bank = screen.getByRole("button", { name: "The bank" });
    const cancel = screen.getByRole("button", { name: "Cancel" });

    // Forward from the last control wraps to the first.
    cancel.focus();
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Tab" });
    expect(document.activeElement).toBe(bank);

    // Backward from the first wraps to the last.
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(cancel);
  });

  it("closes on Escape and returns focus to the button that opened it", () => {
    render(<BankruptHarness />);
    const trigger = openFrom("Open bankruptcy");

    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Escape" });

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
});

describe("the End game dialog starts on a control that can take focus (§13)", () => {
  it("skips a disabled first player rather than leaving focus behind the overlay", () => {
    render(<EndGameHarness />);
    openFrom("Open end game");

    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Bob" }));
  });

  it("returns focus to the trigger on Escape", () => {
    render(<EndGameHarness />);
    const trigger = openFrom("Open end game");

    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Escape" });

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
});
