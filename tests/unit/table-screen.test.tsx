import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * The table and its property ledger, against a stubbed `fetch` returning §8's
 * envelope. The balances are whatever the read says, which is the point: §7's
 * `player_balances` view is the only place a balance comes from, and a screen
 * that recomputed one would be the bug this test would not catch.
 */

const { replace } = vi.hoisted(() => ({ replace: vi.fn() }));

vi.mock("next/navigation", () => ({
  useParams: () => ({ id: "game-1" }),
  useRouter: () => ({ replace }),
}));

import TablePage from "@/app/(app)/games/[id]/page";
import { groupColourClass } from "@/components/group-colour";

const CURRENCY = "X";

function space(index: number, name: string, group: string | null, price: number | null) {
  return {
    id: `us:${index}`,
    board_set: "us",
    space_index: index,
    name,
    kind: group === null ? "go" : "street",
    group_name: group,
    price,
    house_cost: price === null ? null : 5000,
    mortgage_value: price === null ? null : 3000,
    rent_base: price === null ? null : 200,
    rent_1: null,
    rent_2: null,
    rent_3: null,
    rent_4: null,
    rent_hotel: null,
  };
}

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

function holding(spaceId: string, ownerPlayerId: string | null, houses = 0, mortgaged = false) {
  return {
    id: `holding-${spaceId}`,
    game_id: "game-1",
    space_id: spaceId,
    owner_player_id: ownerPlayerId,
    houses,
    mortgaged,
    version: 1,
    space: space(1, "Mediterranean Avenue", "Brown", 6000),
  };
}

function jsonResponse(body: unknown, ok = true, status = 200) {
  return Promise.resolve({ ok, status, json: () => Promise.resolve(body) } as Response);
}

const SPACES = [
  space(0, "GO", null, null),
  space(1, "Mediterranean Avenue", "Brown", 6000),
  space(3, "Baltic Avenue", "Brown", 6000),
  space(39, "Boardwalk", "Dark Blue", 40000),
];

function stubGame(options: { status?: string; holdings?: ReturnType<typeof holding>[] } = {}) {
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) => {
      calls.push(url);
      if (url.startsWith("/api/boards/")) return jsonResponse({ data: SPACES });
      return jsonResponse({
        data: {
          game: {
            id: "game-1",
            host_id: "banker",
            name: "Christmas 2026",
            board_set: "us",
            currency_symbol: CURRENCY,
            starting_balance: 150000,
            status: options.status ?? "active",
            winner_player_id: null,
            created_at: "2026-12-13T09:00:00.000Z",
            updated_at: "2026-12-13T09:30:00.000Z",
            ended_at: null,
          },
          players: [
            player("p1", "Alice", 150000),
            player("p2", "Bob", -2000),
            player("p3", "Carol", 0, true),
          ],
          holdings: options.holdings ?? [holding("us:1", "p1", 3), holding("us:39", null)],
          transactions: [],
        },
      });
    }),
  );
  return calls;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("the table", () => {
  it("shows every player as a card with the balance the read gave", async () => {
    stubGame();
    render(<TablePage />);

    // "Alice" is the card and the owner of a space, so she appears twice.
    expect((await screen.findAllByText("Alice")).length).toBeGreaterThan(1);
    expect(screen.getByText("X1,500.00")).toBeDefined();
    // The negative balance carries the sign and the word, not a colour alone.
    expect(screen.getByText("-X20.00")).toBeDefined();
    expect(screen.getByText("negative")).toBeDefined();
    // And the bankrupt player says so.
    expect(screen.getByText("Out")).toBeDefined();
  });

  it("groups the ledger by colour with every group named", async () => {
    stubGame();
    render(<TablePage />);

    expect(await screen.findByText("Brown")).toBeDefined();
    expect(screen.getByText("Dark Blue")).toBeDefined();
    // §13: a group is never colour alone — the name is the meaning.
    expect(screen.getByText("The rest of the board")).toBeDefined();
    expect(screen.getByText("GO")).toBeDefined();
  });

  it("shows the owner, the houses and the mortgage state of each space", async () => {
    stubGame({ holdings: [holding("us:1", "p1", 5, true), holding("us:39", null)] });
    render(<TablePage />);

    expect((await screen.findAllByText("Alice")).length).toBeGreaterThan(0);
    expect(screen.getByText("Hotel")).toBeDefined();
    expect(screen.getByText("Mortgaged")).toBeDefined();
    // A space nobody owns says so rather than showing nothing. Several do here.
    expect(screen.getAllByText("Unowned").length).toBeGreaterThan(0);
  });

  it("renders the board's own prices, in the game's own currency", async () => {
    stubGame();
    render(<TablePage />);

    // Both brown spaces are 60.00, which is §6.7's point about the two sets.
    expect((await screen.findAllByText("X60.00")).length).toBe(2);
    expect(screen.getByText("X400.00")).toBeDefined();
  });

  it("sends each space to the ledger screen with that space open", async () => {
    stubGame();
    render(<TablePage />);

    // §2 step 6 and §6.7: tapping a space is the way into its detail.
    const row = await screen.findByRole("link", { name: /Mediterranean Avenue/ });
    expect(row.getAttribute("href")).toBe("/games/game-1/ledger?space=us:1");
  });

  it("links Bank to the banking unit and leaves only History disabled", async () => {
    stubGame();
    render(<TablePage />);

    await screen.findAllByText("Alice");
    // §2 step 6: Bank opens the keypad — a link, not the Phase 2 placeholder.
    const bank = screen.getByRole("link", { name: "Bank" });
    expect(bank.getAttribute("href")).toBe("/games/game-1/bank");
    expect(screen.queryByRole("button", { name: "Bank" })).toBeNull();
    // History belongs to Phase 5, and the reason names only that.
    expect(screen.getByRole("button", { name: "History" })).toHaveProperty("disabled", true);
    const status = screen.getByRole("status").textContent ?? "";
    expect(status).toContain("History");
    expect(status).not.toContain("Bank");
    expect(status).not.toContain("next phase");
  });

  it("sends a game that has not started to Setup, and reads no board for it", async () => {
    const calls = stubGame({ status: "setup" });
    render(<TablePage />);

    await waitFor(() => expect(replace).toHaveBeenCalledWith("/games/game-1/setup"));
    expect(calls.some((url) => url.startsWith("/api/boards/"))).toBe(false);
  });

  it("shows the server's message when the table cannot be read", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        jsonResponse({ error: { code: "not_found", message: "That game is not here." } }, false, 404),
      ),
    );
    render(<TablePage />);

    expect(await screen.findByRole("alert")).toHaveProperty("textContent", "That game is not here.");
  });
});

describe("the group colours", () => {
  it("maps the board's own names, whatever case they arrive in", () => {
    // The seed writes 'Brown', 'Dark Blue', 'Light Blue'; the lookup is the one
    // place that knows what those mean.
    expect(groupColourClass("Brown")).toBe("bg-group-brown");
    expect(groupColourClass("dark blue")).toBe("bg-group-dark-blue");
    expect(groupColourClass("Light Blue")).toBe("bg-group-light-blue");
    expect(groupColourClass("  Green  ")).toBe("bg-group-green");
  });

  it("covers all eight of §13's groups", () => {
    for (const name of [
      "Brown",
      "Light Blue",
      "Pink",
      "Orange",
      "Red",
      "Yellow",
      "Green",
      "Dark Blue",
    ]) {
      expect(groupColourClass(name), name).not.toBeNull();
    }
  });

  it("gives no colour rather than a guessed one", () => {
    // A name the board data gains before §13 learns it, and a space with no
    // group at all, both keep the name and lose only the colour.
    expect(groupColourClass("Chartreuse")).toBeNull();
    expect(groupColourClass("")).toBeNull();
  });

  it("draws the colour on the ledger, beside the group's name", async () => {
    stubGame();
    const { container } = render(<TablePage />);

    await screen.findByText("Brown");
    // §13: the colour is an edge, and the name is written beside it.
    expect(container.querySelectorAll(".bg-group-brown").length).toBeGreaterThan(0);
    expect(container.querySelectorAll(".bg-group-dark-blue").length).toBeGreaterThan(0);
  });
});
