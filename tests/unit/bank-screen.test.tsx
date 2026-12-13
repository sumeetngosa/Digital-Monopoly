import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { fireEvent } from "@testing-library/dom";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * §2 steps 7–9: the three ways money moves, and the two-step flow that is easy
 * to build as one step by mistake.
 *
 * The write route is not on `main` yet, so these run against §8's documented
 * shape — which is also the point of stubbing `fetch`: the request bodies are
 * pinned now, and the day the route lands the screen needs no change.
 */

vi.mock("next/navigation", () => ({
  useParams: () => ({ id: "game-1" }),
}));

import BankPage from "@/app/(app)/games/[id]/bank/page";

const CURRENCY = "X";

function player(id: string, name: string, balance: number, bankrupt = false) {
  return {
    id,
    game_id: "game-1",
    name,
    token: "top hat",
    colour: "#123456",
    sort_order: 0,
    starting_balance: 150000,
    status: bankrupt ? "bankrupt" : "active",
    bankrupt_to_player_id: null,
    created_at: "2026-12-13T09:00:00.000Z",
    balance,
    is_negative: balance < 0,
  };
}

function jsonResponse(body: unknown, ok = true, status = 200) {
  return Promise.resolve({ ok, status, json: () => Promise.resolve(body) } as Response);
}

function stubUnit() {
  const calls: { url: string; body?: unknown }[] = [];

  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        calls.push({ url, body: JSON.parse(String(init.body)) });
        return jsonResponse({ data: { transactions: [], balances: [] } });
      }
      return jsonResponse({
        data: {
          game: {
            id: "game-1",
            host_id: "banker",
            name: "Christmas 2026",
            board_set: "us",
            currency_symbol: CURRENCY,
            starting_balance: 150000,
            status: "active",
            winner_player_id: null,
            created_at: "2026-12-13T09:00:00.000Z",
            updated_at: "2026-12-13T09:30:00.000Z",
            ended_at: null,
          },
          players: [player("p1", "Alice", 150000), player("p2", "Bob", 5000)],
          holdings: [],
          transactions: [],
        },
      });
    }),
  );

  return calls;
}

/** Key a whole amount, one digit at a time, the way a banker does. */
function key(digits: string) {
  for (const digit of digits) {
    fireEvent.click(screen.getByRole("button", { name: digit }));
  }
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("the bank screen", () => {
  it("starts with nothing in the slot and nothing keyed", async () => {
    stubUnit();
    render(<BankPage />);

    // The display prompts, and the disabled button says why — the same words,
    // doing two jobs.
    expect((await screen.findAllByText("Tap a card to put it in the slot.")).length).toBeGreaterThan(0);
    expect(screen.getByText("X0.00")).toBeDefined();
    expect(screen.getByRole("button", { name: "PAY IN" })).toHaveProperty("disabled", true);
  });

  it("shows the inserted player's balance in the display", async () => {
    stubUnit();
    render(<BankPage />);

    fireEvent.click(await screen.findByText("Alice"));

    // Alice's balance is 150000 minor units, shown as money, not recomputed.
    // It appears on her card and again in the display, which is the point.
    expect((await screen.findAllByText("X1,500.00")).length).toBeGreaterThan(1);
    expect(screen.getByRole("button", { name: "PAY IN" })).toHaveProperty("disabled", true);
  });

  it("builds the amount on the keypad, two decimals and right-aligned", async () => {
    stubUnit();
    render(<BankPage />);

    fireEvent.click(await screen.findByText("Alice"));
    key("260");

    // 260 is two hundred and sixty, not two sixty: digits are whole units.
    expect(screen.getByText("X260.00")).toBeDefined();
  });

  it("PAY IN is the bank paying the player, and names only the payee", async () => {
    const calls = stubUnit();
    render(<BankPage />);

    fireEvent.click(await screen.findByText("Alice"));
    key("200");
    fireEvent.click(screen.getByRole("button", { name: "PAY IN" }));

    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0].url).toBe("/api/games/game-1/transactions");
    expect(calls[0].body).toMatchObject({
      kind: "pay_in",
      toPlayerId: "p1",
      amount: 20000,
    });
  });

  it("PAY BANK is the player paying the bank, and names only the payer", async () => {
    const calls = stubUnit();
    render(<BankPage />);

    fireEvent.click(await screen.findByText("Alice"));
    key("75");
    fireEvent.click(screen.getByRole("button", { name: "PAY BANK" }));

    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0].body).toMatchObject({
      kind: "pay_bank",
      fromPlayerId: "p1",
      amount: 7500,
    });
  });

  it("pays another player in two steps, and does not write until the payee is chosen", async () => {
    const calls = stubUnit();
    render(<BankPage />);

    fireEvent.click(await screen.findByText("Alice"));
    key("50");
    fireEvent.click(screen.getByRole("button", { name: "PAY ANOTHER PLAYER" }));

    // The unit asks who is being paid, and nothing has been written yet.
    expect(screen.getByText("Which player is being paid?")).toBeDefined();
    expect(calls).toHaveLength(0);

    fireEvent.click(screen.getByText("Bob"));
    expect(screen.getByText(/Alice pays Bob/)).toBeDefined();

    fireEvent.click(screen.getByRole("button", { name: "PAY IN" }));

    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0].body).toMatchObject({
      kind: "pay_player",
      fromPlayerId: "p1",
      toPlayerId: "p2",
      amount: 5000,
    });
  });

  it("carries one idempotency key per intent, and a fresh one for the next", async () => {
    const calls = stubUnit();
    render(<BankPage />);

    fireEvent.click(await screen.findByText("Alice"));
    key("10");
    fireEvent.click(screen.getByRole("button", { name: "PAY BANK" }));
    await waitFor(() => expect(calls).toHaveLength(1));

    const first = (calls[0].body as { idempotencyKey: string }).idempotencyKey;
    expect(first).toBeTruthy();

    // A second, identical payment is a new intent and must not reuse the key —
    // otherwise the server would see it as the first one arriving twice.
    key("10");
    fireEvent.click(screen.getByRole("button", { name: "PAY BANK" }));
    await waitFor(() => expect(calls).toHaveLength(2));

    const second = (calls[1].body as { idempotencyKey: string }).idempotencyKey;
    expect(second).not.toBe(first);
  });

  it("will not send a zero amount", async () => {
    const calls = stubUnit();
    render(<BankPage />);

    fireEvent.click(await screen.findByText("Alice"));
    fireEvent.click(screen.getByRole("button", { name: "0" }));

    expect(screen.getByText("Key in an amount.")).toBeDefined();
    expect(screen.getByRole("button", { name: "PAY BANK" })).toHaveProperty("disabled", true);
    expect(calls).toHaveLength(0);
  });

  it("takes the card out when the inserted card is tapped again", async () => {
    stubUnit();
    render(<BankPage />);

    fireEvent.click(await screen.findByRole("button", { name: /Alice/ }));
    key("20");
    // Once she is in the slot her name is on the card and in the display, so the
    // card is picked out by its role rather than its text.
    fireEvent.click(screen.getByRole("button", { name: /Alice/ }));

    expect(screen.getAllByText("Tap a card to put it in the slot.").length).toBeGreaterThan(0);
    expect(screen.getByText("X0.00")).toBeDefined();
  });

  it("shows the server's message when the write fails, and keeps the amount", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string, init?: RequestInit) => {
        if (init?.method === "POST")
          return jsonResponse(
            { error: { code: "rule_refused", message: "That player is out of the game." } },
            false,
            422,
          );
        return jsonResponse({
          data: {
            game: {
              id: "game-1",
              host_id: "banker",
              name: "Christmas 2026",
              board_set: "us",
              currency_symbol: CURRENCY,
              starting_balance: 150000,
              status: "active",
              winner_player_id: null,
              created_at: "2026-12-13T09:00:00.000Z",
              updated_at: "2026-12-13T09:30:00.000Z",
              ended_at: null,
            },
            players: [player("p1", "Alice", 150000)],
            holdings: [],
            transactions: [],
          },
        });
      }),
    );

    render(<BankPage />);
    fireEvent.click(await screen.findByText("Alice"));
    key("30");
    fireEvent.click(screen.getByRole("button", { name: "PAY BANK" }));

    expect(await screen.findByRole("alert")).toHaveProperty(
      "textContent",
      "That player is out of the game.",
    );
    // The banker does not have to key the amount again to retry.
    expect(screen.getByText("X30.00")).toBeDefined();
  });

  it("cannot be pressed twice while a write is in flight", async () => {
    const calls = stubUnit();
    render(<BankPage />);

    fireEvent.click(await screen.findByText("Alice"));
    key("40");

    const pay = screen.getByRole("button", { name: "PAY BANK" });
    fireEvent.click(pay);
    fireEvent.click(pay);

    await waitFor(() => expect(calls).toHaveLength(1));
  });
});
