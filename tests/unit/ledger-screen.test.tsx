import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { fireEvent } from "@testing-library/dom";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * §2 steps 6 and 11, §6.7: the property ledger and buying one space.
 *
 * The buy route (Lane A, P4T-T02) is not on `main` yet, so these run against
 * §8's documented body — `{ action: "buy", playerId }` — pinned by the stubbed
 * `fetch`. The screen imports `HoldingActionResult` from `lib/types.ts` and the
 * stub answers with that shape, which is what keeps this test honest when the
 * route lands.
 *
 * `useSearchParams` is the only place the open space lives, so the mock is the
 * URL: the tab is told where the banker is by what browser they are on.
 */

const { search } = vi.hoisted(() => ({ search: { value: "" } }));

vi.mock("next/navigation", () => ({
  useParams: () => ({ id: "game-1" }),
  useSearchParams: () => new URLSearchParams(search.value),
}));

import LedgerPage from "@/app/(app)/games/[id]/ledger/page";
import type {
  BoardSpaceRow,
  GameStatus,
  HoldingWithSpace,
  PlayerCard,
  SpaceKind,
} from "@/lib/types";

const CURRENCY = "X";

const STREETS: [number, string, string, number][] = [
  [1, "Mediterranean Avenue", "Brown", 6000],
  [3, "Baltic Avenue", "Brown", 6000],
  [6, "Oriental Avenue", "Light Blue", 10000],
  [8, "Vermont Avenue", "Light Blue", 10000],
  [9, "Connecticut Avenue", "Light Blue", 12000],
  [11, "St. Charles Place", "Pink", 14000],
  [13, "States Avenue", "Pink", 14000],
  [14, "Virginia Avenue", "Pink", 16000],
  [16, "St. James Place", "Orange", 18000],
  [18, "Tennessee Avenue", "Orange", 18000],
  [19, "New York Avenue", "Orange", 20000],
  [21, "Kentucky Avenue", "Red", 22000],
  [23, "Indiana Avenue", "Red", 22000],
  [24, "Illinois Avenue", "Red", 24000],
  [26, "Atlantic Avenue", "Yellow", 26000],
  [27, "Ventnor Avenue", "Yellow", 26000],
  [29, "Marvin Gardens", "Yellow", 28000],
  [31, "Pacific Avenue", "Green", 30000],
  [32, "North Carolina Avenue", "Green", 30000],
  [34, "Pennsylvania Avenue", "Green", 32000],
  [37, "Park Place", "Dark Blue", 35000],
  [39, "Boardwalk", "Dark Blue", 40000],
];

const RAILROADS: [number, string][] = [
  [5, "Reading Railroad"],
  [15, "Pennsylvania Railroad"],
  [25, "B. & O. Railroad"],
  [35, "Short Line"],
];

const UTILITIES: [number, string][] = [
  [12, "Electric Company"],
  [28, "Water Works"],
];

const OTHERS: [number, string, SpaceKind][] = [
  [0, "GO", "go"],
  [2, "Community Chest", "card"],
  [4, "Income Tax", "tax"],
  [7, "Chance", "card"],
  [10, "Just Visiting", "jail"],
  [17, "Community Chest", "card"],
  [20, "Free Parking", "free_parking"],
  [22, "Chance", "card"],
  [30, "Go to Jail", "go_to_jail"],
  [33, "Community Chest", "card"],
  [36, "Chance", "card"],
  [38, "Luxury Tax", "tax"],
];

const GROUPS = [
  "Brown",
  "Light Blue",
  "Pink",
  "Orange",
  "Red",
  "Yellow",
  "Green",
  "Dark Blue",
];

/** The 40 spaces of the US set, in board order, in minor units. */
function board(): BoardSpaceRow[] {
  const spaces = new Map<number, BoardSpaceRow>();

  for (const [index, name, group, price] of STREETS) {
    spaces.set(index, space(index, name, "street", group, price));
  }
  for (const [index, name] of RAILROADS) {
    spaces.set(index, space(index, name, "railroad", null, 20000));
  }
  for (const [index, name] of UTILITIES) {
    spaces.set(index, space(index, name, "utility", null, 15000));
  }
  for (const [index, name, kind] of OTHERS) {
    spaces.set(index, space(index, name, kind, null, null));
  }

  return [...spaces.entries()].sort(([a], [b]) => a - b).map(([, value]) => value);
}

function space(
  index: number,
  name: string,
  kind: SpaceKind,
  group: string | null,
  price: number | null,
): BoardSpaceRow {
  return {
    id: `us:${String(index).padStart(2, "0")}`,
    board_set: "us",
    space_index: index,
    name,
    kind,
    group_name: group,
    price,
    house_cost: price === null ? null : price / 2,
    mortgage_value: price === null ? null : price / 2,
    rent_base: price === null ? null : price / 10,
    rent_1: null,
    rent_2: null,
    rent_3: null,
    rent_4: null,
    rent_hotel: null,
  };
}

const SPACES = board();

function player(id: string, name: string, balance: number, bankrupt = false): PlayerCard {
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

const PLAYERS = [player("p1", "Alice", 150000), player("p2", "Bob", 120000)];

/** One holding per ownable space, all unowned unless the test says otherwise. */
function holdings(owners: Record<string, string | null> = {}): HoldingWithSpace[] {
  return SPACES.filter((item) => item.price !== null).map((item) => ({
    id: `holding-${item.id}`,
    game_id: "game-1",
    space_id: item.id,
    owner_player_id: owners[item.id] ?? null,
    houses: 0,
    mortgaged: false,
    version: 1,
    space: item,
  }));
}

function detail(status: GameStatus, owners: Record<string, string | null>, players: PlayerCard[]) {
  return {
    game: {
      id: "game-1",
      host_id: "banker",
      name: "Christmas 2026",
      board_set: "us",
      currency_symbol: CURRENCY,
      starting_balance: 150000,
      status,
      winner_player_id: null,
      created_at: "2026-12-13T09:00:00.000Z",
      updated_at: "2026-12-13T09:30:00.000Z",
      ended_at: null,
    },
    players,
    holdings: holdings(owners),
    transactions: [],
  };
}

function jsonResponse(body: unknown, ok = true, status = 200) {
  return Promise.resolve({ ok, status, json: () => Promise.resolve(body) } as Response);
}

const TRANSACTION = {
  id: "txn-1",
  game_id: "game-1",
  kind: "buy_property",
  from_player_id: "p1",
  to_player_id: null,
  amount: 6000,
  holding_id: "holding-us:01",
  batch_id: null,
  memo: null,
  reverses_transaction_id: null,
  idempotency_key: "key-1",
  created_by: "banker",
  created_at: "2026-12-13T09:40:00.000Z",
};

/**
 * Stubs the two reads and the buy route. The owners map is the stub's own
 * state: a successful buy assigns the space, so the re-read the screen makes
 * after a buy answers with the new owner — which is the point of re-reading.
 */
function stubLedger(
  options: {
    status?: GameStatus;
    players?: PlayerCard[];
    owners?: Record<string, string | null>;
    refuseWith?: { code: string; message: string };
  } = {},
) {
  const calls: { url: string; body?: unknown }[] = [];
  const owners: Record<string, string | null> = { ...(options.owners ?? {}) };

  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        const body = JSON.parse(String(init.body)) as { action: string; playerId: string };
        calls.push({ url, body });

        if (options.refuseWith !== undefined) {
          return jsonResponse({ error: options.refuseWith }, false, 409);
        }

        const holdingId = url.split("/").pop();
        const holding = holdings(owners).find((item) => item.id === holdingId);
        if (holding !== undefined) owners[holding.space_id] = body.playerId;

        return jsonResponse({
          data: {
            holding: { ...holding, owner_player_id: body.playerId, version: 2 },
            transaction: TRANSACTION,
          },
        });
      }

      if (url.startsWith("/api/boards/")) return jsonResponse({ data: SPACES });

      return jsonResponse({
        data: detail(options.status ?? "active", owners, options.players ?? PLAYERS),
      });
    }),
  );

  return calls;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  search.value = "";
});

describe("the ledger screen", () => {
  it("shows all 40 spaces grouped by colour, in board order, with the board's prices", async () => {
    stubLedger();
    const { container } = render(<LedgerPage />);

    await screen.findByText("Mediterranean Avenue");

    // Every space on the board, not only the owned ones.
    expect(container.querySelectorAll("li")).toHaveLength(40);

    // §13: a group is never colour alone — its name is written.
    for (const group of GROUPS) expect(screen.getByText(group)).toBeDefined();
    expect(screen.getByText("The rest of the board")).toBeDefined();

    // §6.7's done-when, in the game's own currency: 60.00 and 400.00 from the
    // board read, not from anything the screen decided.
    expect(screen.getAllByText("X60.00")).toHaveLength(2);
    expect(screen.getByText("X400.00")).toBeDefined();
  });

  it("opens the detail for the space named in the URL", async () => {
    search.value = "space=us:01";
    stubLedger();
    render(<LedgerPage />);

    expect(
      await screen.findByRole("heading", { name: "Mediterranean Avenue" }),
    ).toBeDefined();
    // The price is the board's, and it is what the button offers.
    expect(screen.getByRole("button", { name: "Buy for X60.00" })).toBeDefined();
    expect(screen.getByText("House cost")).toBeDefined();
    expect(screen.getByText("Mortgage value")).toBeDefined();
  });

  it("says a space nobody can own is not for sale, and offers no Buy", async () => {
    search.value = "space=us:00";
    stubLedger();
    render(<LedgerPage />);

    expect(await screen.findByText("This space is not for sale.")).toBeDefined();
    expect(screen.queryByRole("button", { name: /^Buy for/ })).toBeNull();
  });

  it("asks which player is buying, then sends the right route and body", async () => {
    search.value = "space=us:01";
    const calls = stubLedger();
    render(<LedgerPage />);

    fireEvent.click(await screen.findByRole("button", { name: "Buy for X60.00" }));
    expect(screen.getByText("Who is buying?")).toBeDefined();
    expect(calls).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: "Alice" }));

    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0].url).toBe("/api/games/game-1/holdings/holding-us:01");
    // §8's body exactly: the price is the board's, never a number from here.
    expect(calls[0].body).toEqual({ action: "buy", playerId: "p1" });

    // The screen re-reads: the space is now hers, and the outcome is in words.
    expect(await screen.findByText("Alice bought Mediterranean Avenue for X60.00.")).toBeDefined();
    expect(await screen.findByText("Owned by Alice.")).toBeDefined();
  });

  it("sends one request when the buyer is tapped twice", async () => {
    search.value = "space=us:01";
    const calls = stubLedger();
    render(<LedgerPage />);

    fireEvent.click(await screen.findByRole("button", { name: "Buy for X60.00" }));
    const alice = screen.getByRole("button", { name: "Alice" });
    fireEvent.click(alice);
    fireEvent.click(alice);

    await waitFor(() => expect(calls).toHaveLength(1));
  });

  it("keeps Buy disabled and says the space is owned", async () => {
    search.value = "space=us:01";
    stubLedger({ owners: { "us:01": "p1" } });
    render(<LedgerPage />);

    expect(await screen.findByText("Owned by Alice.")).toBeDefined();
    expect(screen.getByRole("button", { name: "Buy for X60.00" })).toHaveProperty(
      "disabled",
      true,
    );
  });

  it("keeps Buy disabled once the game has ended, and says so", async () => {
    search.value = "space=us:01";
    stubLedger({ status: "ended" });
    render(<LedgerPage />);

    expect(await screen.findByText("This game has ended.")).toBeDefined();
    expect(screen.getByRole("button", { name: "Buy for X60.00" })).toHaveProperty(
      "disabled",
      true,
    );
  });

  it("keeps Buy disabled when there is nobody to buy it", async () => {
    search.value = "space=us:01";
    stubLedger({ players: [] });
    render(<LedgerPage />);

    expect(await screen.findByText("There are no players in this game.")).toBeDefined();
    expect(screen.getByRole("button", { name: "Buy for X60.00" })).toHaveProperty(
      "disabled",
      true,
    );
  });

  it("shows the server's refusal in its own words and stays on the space", async () => {
    search.value = "space=us:01";
    stubLedger({
      refuseWith: { code: "conflict", message: "That space is already owned." },
    });
    render(<LedgerPage />);

    fireEvent.click(await screen.findByRole("button", { name: "Buy for X60.00" }));
    fireEvent.click(screen.getByRole("button", { name: "Alice" }));

    expect(await screen.findByRole("alert")).toHaveProperty(
      "textContent",
      "That space is already owned.",
    );
    // The detail is still open, so the banker can see what they were buying.
    expect(screen.getByRole("heading", { name: "Mediterranean Avenue" })).toBeDefined();
  });
});
