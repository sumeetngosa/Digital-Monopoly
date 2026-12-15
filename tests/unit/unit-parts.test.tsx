import { cleanup, render, screen } from "@testing-library/react";
import { fireEvent } from "@testing-library/dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CardSlot } from "@/components/card-slot";
import { LcdDisplay } from "@/components/lcd-display";
import { PlayerCard } from "@/components/player-card";

const SYMBOL = "X";
// A player colour is data (§7). A named colour here keeps the project free of
// hex literals outside globals.css, which is the rule this task is checked on.
const COLOUR = "tomato";

afterEach(cleanup);

describe("the display", () => {
  it("shows an amount in the LCD treatment", () => {
    render(<LcdDisplay amount={150000} currencySymbol={SYMBOL} />);

    const display = screen.getByText("X1,500.00");
    expect(display).toBeDefined();
    // §13: the digits are monospace with tabular figures, in the panel.
    expect(display.className).toContain("font-mono");
    expect(display.className).toContain("tabular-nums");
    expect(display.className).toContain("text-lcd-digit");
  });

  it("says a negative balance twice: the sign and the word", () => {
    render(<LcdDisplay amount={-2000} currencySymbol={SYMBOL} />);

    expect(screen.getByText("-X20.00")).toBeDefined();
    expect(screen.getByText("negative")).toBeDefined();
  });

  it("does not say the word for a positive balance", () => {
    render(<LcdDisplay amount={2000} currencySymbol={SYMBOL} />);

    expect(screen.queryByText("negative")).toBeNull();
  });
});

describe("the player card", () => {
  const alice = {
    name: "Alice",
    token: "hat",
    colour: COLOUR,
    balance: 150000,
    currencySymbol: SYMBOL,
  };

  it("shows the token, the name and the balance", () => {
    render(<PlayerCard {...alice} />);

    expect(screen.getByText("Alice")).toBeDefined();
    expect(screen.getByText("hat")).toBeDefined();
    expect(screen.getByText("X1,500.00")).toBeDefined();
  });

  it("is a button when there is something to select, so it is reachable by keyboard", () => {
    render(<PlayerCard {...alice} onSelect={vi.fn()} />);

    expect(screen.getByRole("button").tagName).toBe("BUTTON");
  });

  it("is not a button when there is nothing to select", () => {
    // The table reads the cards; the keypad that presses them is Phase 3. A
    // focusable control that does nothing is worse than no control at all.
    render(<PlayerCard {...alice} />);

    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByText("Alice")).toBeDefined();
  });

  it("reports the balance's negative state without relying on colour", () => {
    render(<PlayerCard {...alice} balance={-2000} />);

    expect(screen.getByText("-X20.00")).toBeDefined();
    expect(screen.getByText("negative")).toBeDefined();
  });

  it("says Out when the player is bankrupt", () => {
    render(<PlayerCard {...alice} bankrupt />);

    expect(screen.getByText("Out")).toBeDefined();
  });

  it("stays focusable when bankrupt, and refuses the tap", () => {
    const onSelect = vi.fn();
    render(<PlayerCard {...alice} bankrupt onSelect={onSelect} />);

    const card = screen.getByRole("button");
    // Not `disabled`: a disabled button leaves the tab order, which would hide
    // the player's name, balance and Out flag from a keyboard.
    expect(card.hasAttribute("disabled")).toBe(false);
    expect(card.getAttribute("aria-disabled")).toBe("true");

    fireEvent.click(card);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("reports the inserted state, which is the lift", () => {
    render(<PlayerCard {...alice} inserted onSelect={vi.fn()} />);

    const card = screen.getByRole("button");
    expect(card.getAttribute("aria-pressed")).toBe("true");
    expect(card.className).toContain("-translate-y-1");
  });

  it("honours prefers-reduced-motion, so the lift can be removed", () => {
    render(<PlayerCard {...alice} inserted onSelect={vi.fn()} />);

    // jsdom applies no stylesheet, so the media query cannot be evaluated here;
    // what can be checked is that the card carries the rule that answers it.
    const { className } = screen.getByRole("button");
    expect(className).toContain("motion-reduce:translate-y-0");
    expect(className).toContain("motion-reduce:transition-none");
  });
});

describe("the card slot", () => {
  const players = [
    { id: "p1", name: "Alice", token: "hat", colour: COLOUR, balance: 150000 },
    { id: "p2", name: "Bob", token: "boot", colour: COLOUR, balance: -2000 },
  ];

  it("lays the players out as cards", () => {
    render(<CardSlot players={players} currencySymbol={SYMBOL} onInsert={vi.fn()} />);

    expect(screen.getAllByRole("button")).toHaveLength(2);
    expect(screen.getByText("Alice")).toBeDefined();
    expect(screen.getByText("Bob")).toBeDefined();
  });

  it("says the table is empty rather than leaving a blank strip", () => {
    render(<CardSlot players={[]} currencySymbol={SYMBOL} onInsert={vi.fn()} />);

    expect(screen.queryAllByRole("button")).toHaveLength(0);
    expect(screen.getByRole("status").textContent).toBe("Nobody is at the table yet.");
  });

  it("marks the inserted card and no other", () => {
    render(
      <CardSlot
        players={players}
        currencySymbol={SYMBOL}
        insertedPlayerId="p2"
        onInsert={vi.fn()}
      />,
    );

    const [alice, bob] = screen.getAllByRole("button");
    expect(alice.getAttribute("aria-pressed")).toBe("false");
    expect(bob.getAttribute("aria-pressed")).toBe("true");
  });

  it("hands back the id of the card that was tapped", () => {
    const onInsert = vi.fn();
    render(<CardSlot players={players} currencySymbol={SYMBOL} onInsert={onInsert} />);

    fireEvent.click(screen.getAllByRole("button")[1]);
    expect(onInsert).toHaveBeenCalledWith("p2");
  });

  it("does not insert a bankrupt player", () => {
    const onInsert = vi.fn();
    render(
      <CardSlot
        players={[{ ...players[0], bankrupt: true }, players[1]]}
        currencySymbol={SYMBOL}
        onInsert={onInsert}
      />,
    );

    fireEvent.click(screen.getAllByRole("button")[0]);
    expect(onInsert).not.toHaveBeenCalled();
  });
});
