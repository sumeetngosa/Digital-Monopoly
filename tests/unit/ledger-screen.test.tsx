import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { fireEvent } from "@testing-library/dom";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * §2 steps 6 and 11, §6.7: the property ledger and buying one space.
 *
 * The foot of the file also covers §2 step 6 and §6.5's **History** screen: the
 * money ledger's rows, filters, batch groups and reversals.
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
import { Ledger } from "@/components/ledger";
import type {
  BoardSpaceRow,
  GameStatus,
  HoldingWithSpace,
  PlayerCard,
  PlayerRow,
  SpaceKind,
  TransactionRow,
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

/** The mutable state the stub applies every write to: the screen re-reads it. */
type HoldingState = {
  owner: string | null;
  houses: number;
  mortgaged: boolean;
  version: number;
};

type StubOptions = {
  status?: GameStatus;
  players?: PlayerCard[];
  owners?: Record<string, string | null>;
  houses?: Record<string, number>;
  mortgaged?: string[];
  /** A buy's server error. */
  refuseWith?: { code: string; message: string };
  /** An action's error, the server's own sentence. */
  actionRefuseWith?: { code: string; message: string };
  /** The first action POST answers 409, and the space changed under the screen. */
  conflictOnce?: boolean;
};

function initialState(options: StubOptions): Map<string, HoldingState> {
  const state = new Map<string, HoldingState>();

  for (const item of SPACES) {
    if (item.price === null) continue;
    state.set(item.id, {
      owner: options.owners?.[item.id] ?? null,
      houses: options.houses?.[item.id] ?? 0,
      mortgaged: options.mortgaged?.includes(item.id) ?? false,
      version: 1,
    });
  }

  return state;
}

/** One holding per ownable space, read from the stub's state (§7). */
function holdingsFrom(state: Map<string, HoldingState>): HoldingWithSpace[] {
  return SPACES.filter((item) => item.price !== null).map((item) => {
    const entry = state.get(item.id) ?? {
      owner: null,
      houses: 0,
      mortgaged: false,
      version: 1,
    };

    return {
      id: `holding-${item.id}`,
      game_id: "game-1",
      space_id: item.id,
      owner_player_id: entry.owner,
      houses: entry.houses,
      mortgaged: entry.mortgaged,
      version: entry.version,
      space: item,
    };
  });
}

function detail(status: GameStatus, state: Map<string, HoldingState>, players: PlayerCard[]) {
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
    holdings: holdingsFrom(state),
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

function transactionFor(action: string, amount: number, holdingId: string) {
  return { ...TRANSACTION, id: `txn-${action}`, kind: action, amount, holding_id: holdingId };
}

/**
 * Stubs the two reads and both write routes. The holding state is the stub's
 * own: a successful write changes it and the re-read the screen makes answers
 * from it, so the version the screen sends next is the version it just read.
 */
function stubLedger(options: StubOptions = {}) {
  const calls: { url: string; body?: unknown }[] = [];
  const state = initialState(options);
  let actionPosts = 0;

  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        const body = JSON.parse(String(init.body)) as {
          action: string;
          playerId?: string;
          version?: number;
        };
        calls.push({ url, body });

        const holdingId = url.split("/").pop() ?? "";
        const spaceId = holdingId.replace(/^holding-/, "");
        const space = SPACES.find((item) => item.id === spaceId);
        const entry = state.get(spaceId);

        if (space === undefined || entry === undefined) {
          return jsonResponse(
            { error: { code: "not_found", message: "That space is not here." } },
            false,
            404,
          );
        }

        if (url.startsWith("/api/holdings/")) {
          actionPosts += 1;

          if (options.actionRefuseWith !== undefined) {
            return jsonResponse({ error: options.actionRefuseWith }, false, 422);
          }

          if (options.conflictOnce === true && actionPosts === 1) {
            // Someone changed the space while the banker was looking.
            entry.version += 1;
            entry.mortgaged = true;
            return jsonResponse(
              {
                error: {
                  code: "conflict",
                  message: "That space changed while you were looking.",
                },
              },
              false,
              409,
            );
          }

          let amount = 0;
          switch (body.action) {
            case "build_house":
              entry.houses += 1;
              amount = space.house_cost ?? 0;
              break;
            case "build_hotel":
              entry.houses = 5;
              amount = space.house_cost ?? 0;
              break;
            case "sell_house":
              entry.houses -= 1;
              amount = (space.house_cost ?? 0) / 2;
              break;
            case "sell_hotel":
              // §8: a hotel sells back as four houses.
              entry.houses = 4;
              amount = (space.house_cost ?? 0) / 2;
              break;
            case "mortgage":
              entry.mortgaged = true;
              amount = space.mortgage_value ?? 0;
              break;
            case "redeem":
              entry.mortgaged = false;
              amount =
                (space.mortgage_value ?? 0) + Math.ceil((space.mortgage_value ?? 0) / 10);
              break;
            default:
              break;
          }
          entry.version += 1;

          return jsonResponse({
            data: {
              holding: {
                id: holdingId,
                game_id: "game-1",
                space_id: spaceId,
                owner_player_id: entry.owner,
                houses: entry.houses,
                mortgaged: entry.mortgaged,
                version: entry.version,
              },
              transaction: transactionFor(body.action, amount, holdingId),
            },
          });
        }

        // §2 step 11's buy.
        if (options.refuseWith !== undefined) {
          return jsonResponse({ error: options.refuseWith }, false, 409);
        }

        entry.owner = body.playerId ?? entry.owner;
        entry.version += 1;

        return jsonResponse({
          data: {
            holding: {
              id: holdingId,
              game_id: "game-1",
              space_id: spaceId,
              owner_player_id: entry.owner,
              houses: entry.houses,
              mortgaged: entry.mortgaged,
              version: entry.version,
            },
            transaction: transactionFor("buy_property", space.price ?? 0, holdingId),
          },
        });
      }

      if (url.startsWith("/api/boards/")) return jsonResponse({ data: SPACES });

      return jsonResponse({
        data: detail(options.status ?? "active", state, options.players ?? PLAYERS),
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

    // Buy and each of the five changes says the same thing.
    expect((await screen.findAllByText("This game has ended.")).length).toBeGreaterThan(0);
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

describe("changes on an owned space (§2 steps 13–14)", () => {
  // The three light-blue streets: a complete group, so §6.7's build test can
  // pass, and every amount the panel prints is the board's.
  const LIGHT_BLUE = { "us:06": "p1", "us:08": "p1", "us:09": "p1" };

  it("builds a house and sends the action with the version it read", async () => {
    search.value = "space=us:06";
    const calls = stubLedger({ owners: LIGHT_BLUE });
    render(<LedgerPage />);

    expect((await screen.findAllByText("Costs X50.00.")).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: "Build house" }));

    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0].url).toBe("/api/holdings/holding-us:06");
    expect(calls[0].body).toEqual({ action: "build_house", version: 1 });

    // The sentence, the houses and the version are the server's.
    expect(
      await screen.findByText("Alice built a house on Oriental Avenue for X50.00."),
    ).toBeDefined();
  });

  it("builds a hotel only from four houses, and charges one house cost", async () => {
    search.value = "space=us:06";
    const fours = { "us:06": 4, "us:08": 4, "us:09": 4 };
    const calls = stubLedger({ owners: LIGHT_BLUE, houses: fours });
    render(<LedgerPage />);

    fireEvent.click(await screen.findByRole("button", { name: "Build hotel" }));

    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0].url).toBe("/api/holdings/holding-us:06");
    expect(calls[0].body).toEqual({ action: "build_hotel", version: 1 });
    expect(
      await screen.findByText("Alice built a hotel on Oriental Avenue for X50.00."),
    ).toBeDefined();
  });

  it("sells a house back for half the house cost", async () => {
    search.value = "space=us:06";
    const calls = stubLedger({ owners: LIGHT_BLUE, houses: { "us:06": 2 } });
    render(<LedgerPage />);

    expect(await screen.findByText("Returns X25.00.")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Sell house" }));

    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0].body).toEqual({ action: "sell_house", version: 1 });
    expect(
      await screen.findByText("Alice sold a house on Oriental Avenue for X25.00."),
    ).toBeDefined();
  });

  it("mortgages a space for the mortgage value, and sends its version", async () => {
    search.value = "space=us:05";
    const calls = stubLedger({ owners: { "us:05": "p1" } });
    render(<LedgerPage />);

    // Reading Railroad is $200.00; the printed mortgage value is half.
    expect(await screen.findByText("Pays X100.00.")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Mortgage" }));

    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0].url).toBe("/api/holdings/holding-us:05");
    expect(calls[0].body).toEqual({ action: "mortgage", version: 1 });
    expect(await screen.findByText("Alice mortgaged Reading Railroad for X100.00.")).toBeDefined();
  });

  it("redeems a mortgage for its value plus a tenth, and sends its version", async () => {
    search.value = "space=us:05";
    const calls = stubLedger({ owners: { "us:05": "p1" }, mortgaged: ["us:05"] });
    render(<LedgerPage />);

    expect(await screen.findByText("Costs X110.00.")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Redeem" }));

    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0].body).toEqual({ action: "redeem", version: 1 });
    expect(await screen.findByText("Alice redeemed Reading Railroad for X110.00.")).toBeDefined();
  });

  it("sends the version the screen re-read, not the one it started with", async () => {
    search.value = "space=us:05";
    const calls = stubLedger({ owners: { "us:05": "p1" } });
    render(<LedgerPage />);

    fireEvent.click(await screen.findByRole("button", { name: "Mortgage" }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0].body).toEqual({ action: "mortgage", version: 1 });

    // The write bumped the holding to version 2; the screen re-read it, and the
    // next action carries that number — not a fresh 1 and not an omitted field.
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Redeem" })).toHaveProperty("disabled", false),
    );
    fireEvent.click(screen.getByRole("button", { name: "Redeem" }));

    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1].body).toEqual({ action: "redeem", version: 2 });
  });

  it("re-reads on a stale version (409) and does not retry the same number", async () => {
    search.value = "space=us:05";
    const calls = stubLedger({ owners: { "us:05": "p1" }, conflictOnce: true });
    render(<LedgerPage />);

    fireEvent.click(await screen.findByRole("button", { name: "Mortgage" }));

    expect(await screen.findByRole("alert")).toHaveProperty(
      "textContent",
      "Someone changed this space — the ledger has been re-read. Check it and try again.",
    );
    // One press, one request: the refusal is not retried behind the banker.
    expect(calls).toHaveLength(1);
    expect(calls[0].body).toEqual({ action: "mortgage", version: 1 });

    // The re-read shows the space mortgaged at version 2, so Redeem is available
    // and carries the number the server now has.
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Redeem" })).toHaveProperty("disabled", false),
    );
    fireEvent.click(screen.getByRole("button", { name: "Redeem" }));

    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1].body).toEqual({ action: "redeem", version: 2 });
  });

  it("shows a rule refusal (422) in the server's own words", async () => {
    search.value = "space=us:06";
    const calls = stubLedger({
      owners: LIGHT_BLUE,
      actionRefuseWith: {
        code: "rule_refused",
        message: "You cannot build while a street in the group is mortgaged.",
      },
    });
    render(<LedgerPage />);

    fireEvent.click(await screen.findByRole("button", { name: "Build house" }));

    expect(await screen.findByRole("alert")).toHaveProperty(
      "textContent",
      "You cannot build while a street in the group is mortgaged.",
    );
    expect(calls).toHaveLength(1);
  });
});

describe("the disabled reasons (§2 steps 13–14, §6.7)", () => {
  const LIGHT_BLUE = { "us:06": "p1", "us:08": "p1", "us:09": "p1" };

  async function open(spaceId: string, options: StubOptions = {}) {
    search.value = `space=${spaceId}`;
    const calls = stubLedger(options);
    render(<LedgerPage />);
    // Every priced space renders the five actions; waiting for one proves the
    // detail is on screen.
    await screen.findByRole("button", { name: "Build house" });
    return calls;
  }

  it("says nothing is owned when nobody has the space", async () => {
    await open("us:06");

    expect(screen.getByRole("button", { name: "Build house" })).toHaveProperty(
      "disabled",
      true,
    );
    // All five, including mortgage and redeem: the space has no owner.
    expect(screen.getAllByText("This space is not owned.")).toHaveLength(5);
  });

  it("refuses a build when the colour group is not complete", async () => {
    await open("us:06", { owners: { "us:06": "p1" } });

    expect(screen.getByRole("button", { name: "Build house" })).toHaveProperty(
      "disabled",
      true,
    );
    expect(
      screen.getAllByText("You need every street in the colour group before building."),
    ).toHaveLength(2);
  });

  it("refuses a build while a street in the group is mortgaged", async () => {
    await open("us:06", { owners: LIGHT_BLUE, mortgaged: ["us:08"] });

    expect(screen.getByRole("button", { name: "Build hotel" })).toHaveProperty(
      "disabled",
      true,
    );
    expect(
      screen.getAllByText("You cannot build while a street in the group is mortgaged."),
    ).toHaveLength(2);
  });

  it("refuses a fifth house, and allows the hotel instead", async () => {
    await open("us:06", {
      owners: LIGHT_BLUE,
      houses: { "us:06": 4, "us:08": 4, "us:09": 4 },
    });

    expect(screen.getByRole("button", { name: "Build house" })).toHaveProperty(
      "disabled",
      true,
    );
    expect(
      screen.getByText("That street already has four houses — build a hotel instead."),
    ).toBeDefined();
    expect(screen.getByRole("button", { name: "Build hotel" })).toHaveProperty(
      "disabled",
      false,
    );
  });

  it("refuses a build on a street that already has a hotel", async () => {
    await open("us:06", {
      owners: LIGHT_BLUE,
      houses: { "us:06": 5, "us:08": 5, "us:09": 5 },
    });

    expect(
      screen.getAllByText("That street already has a hotel.").length,
    ).toBeGreaterThanOrEqual(2);
  });

  it("refuses an uneven build", async () => {
    await open("us:06", { owners: LIGHT_BLUE, houses: { "us:06": 1 } });

    expect(screen.getByRole("button", { name: "Build house" })).toHaveProperty(
      "disabled",
      true,
    );
    expect(
      screen.getByText("Build evenly: every street in the group needs a house first."),
    ).toBeDefined();
  });

  it("refuses a hotel before four houses", async () => {
    await open("us:06", { owners: LIGHT_BLUE, houses: { "us:06": 2 } });

    expect(screen.getByRole("button", { name: "Build hotel" })).toHaveProperty(
      "disabled",
      true,
    );
    expect(
      screen.getByText("A hotel replaces four houses, so that street needs four first."),
    ).toBeDefined();
  });

  it("refuses houses on a railroad", async () => {
    await open("us:05", { owners: { "us:05": "p1" } });

    expect(screen.getByRole("button", { name: "Build house" })).toHaveProperty(
      "disabled",
      true,
    );
    // Build house, build hotel and sell house all say the same thing.
    expect(
      screen.getAllByText("Only a street can have houses on it.").length,
    ).toBeGreaterThanOrEqual(2);
  });

  it("refuses a sale when there is no house", async () => {
    await open("us:06", { owners: LIGHT_BLUE });

    expect(screen.getByRole("button", { name: "Sell house" })).toHaveProperty(
      "disabled",
      true,
    );
    expect(screen.getByText("There is no house to sell.")).toBeDefined();
  });

  it("sells a hotel back as four houses, for half the house cost", async () => {
    const calls = await open("us:06", {
      owners: LIGHT_BLUE,
      houses: { "us:06": 5 },
    });

    // The control follows the space: a hotel is not sold one house at a time.
    expect(screen.queryByRole("button", { name: "Sell house" })).toBeNull();
    expect(screen.getByText("Returns X25.00.")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Sell hotel" }));

    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0].url).toBe("/api/holdings/holding-us:06");
    expect(calls[0].body).toEqual({ action: "sell_hotel", version: 1 });
    expect(
      await screen.findByText("Alice sold the hotel on Oriental Avenue for X25.00."),
    ).toBeDefined();

    // The re-read answers with four houses, so the row is Sell house again.
    expect(await screen.findByRole("button", { name: "Sell house" })).toHaveProperty(
      "disabled",
      false,
    );
    expect(screen.queryByRole("button", { name: "Sell hotel" })).toBeNull();
  });

  it("refuses a mortgage while houses stand on the space", async () => {
    await open("us:06", { owners: LIGHT_BLUE, houses: { "us:06": 2 } });

    expect(screen.getByRole("button", { name: "Mortgage" })).toHaveProperty(
      "disabled",
      true,
    );
    expect(screen.getByText("Sell the houses before mortgaging.")).toBeDefined();
  });

  it("refuses to mortgage a space twice", async () => {
    await open("us:05", { owners: { "us:05": "p1" }, mortgaged: ["us:05"] });

    expect(screen.getByRole("button", { name: "Mortgage" })).toHaveProperty(
      "disabled",
      true,
    );
    expect(screen.getByText("This space is already mortgaged.")).toBeDefined();
  });

  it("refuses a redemption when the space is not mortgaged", async () => {
    await open("us:05", { owners: { "us:05": "p1" } });

    expect(screen.getByRole("button", { name: "Redeem" })).toHaveProperty(
      "disabled",
      true,
    );
    expect(screen.getByText("This space is not mortgaged.")).toBeDefined();
  });

  it("refuses every change once the game has ended", async () => {
    await open("us:06", { status: "ended", owners: LIGHT_BLUE });

    // The five changes, plus the buy section's own reason.
    expect(screen.getAllByText("This game has ended.")).toHaveLength(6);
  });
});

// ---------------------------------------------------------------------------
// §2 step 6 and §6.5: the History screen.
// ---------------------------------------------------------------------------

function person(id: string, name: string, starting = 150000): PlayerRow {
  return {
    id,
    game_id: "game-1",
    name,
    token: "top hat",
    colour: "#123456",
    sort_order: 0,
    starting_balance: starting,
    status: "active",
    bankrupt_to_player_id: null,
    created_at: "2026-12-13T09:00:00.000Z",
  };
}

let movementCount = 0;

/** One ledger row, with the fields a test does not care about filled in. */
function movement(partial: Partial<TransactionRow> = {}): TransactionRow {
  movementCount += 1;

  return {
    id: `txn-${movementCount}`,
    game_id: "game-1",
    kind: "pay_player",
    from_player_id: "p1",
    to_player_id: "p2",
    amount: 5000,
    holding_id: null,
    batch_id: null,
    memo: null,
    reverses_transaction_id: null,
    idempotency_key: `key-${movementCount}`,
    created_by: "banker",
    created_at: `2026-12-13T10:${String(movementCount).padStart(2, "0")}:00.000Z`,
    ...partial,
  };
}

const HISTORY_PLAYERS = [
  person("p1", "Alice", 150000),
  person("p2", "Bob", 120000),
  person("p3", "Carol", 152500),
];

describe("the history screen (§2 step 6, §6.5)", () => {
  it("renders each movement with the money, both ends and the time", () => {
    render(
      <Ledger
        players={HISTORY_PLAYERS}
        currencySymbol={CURRENCY}
        transactions={[
          movement({
            id: "rent-1",
            kind: "rent",
            from_player_id: "p2",
            to_player_id: "p1",
            amount: 2500,
            created_at: "2026-12-13T10:05:00.000Z",
          }),
          movement({
            id: "pay-1",
            kind: "pay_player",
            from_player_id: "p1",
            to_player_id: "p2",
            amount: 5000,
            created_at: "2026-12-13T10:00:00.000Z",
          }),
        ]}
      />,
    );

    expect(screen.getByText("Bob paid Alice")).toBeDefined();
    expect(screen.getByText("Alice paid Bob")).toBeDefined();
    expect(screen.getByText("X25.00")).toBeDefined();
    expect(screen.getByText("X50.00")).toBeDefined();
    expect(screen.getByText("13 Dec 2026 · 10:05")).toBeDefined();
    expect(screen.getByText("13 Dec 2026 · 10:00")).toBeDefined();
  });

  it("filters by player and shows that player's running balance", () => {
    render(
      <Ledger
        players={HISTORY_PLAYERS}
        currencySymbol={CURRENCY}
        transactions={[
          // Newest first, as the page reads them.
          movement({
            id: "carol-1",
            kind: "pay_bank",
            from_player_id: "p3",
            to_player_id: null,
            amount: 7000,
            created_at: "2026-12-13T10:02:00.000Z",
          }),
          movement({
            id: "alice-1",
            kind: "pay_player",
            from_player_id: "p1",
            to_player_id: "p2",
            amount: 5000,
            created_at: "2026-12-13T10:00:00.000Z",
          }),
        ]}
      />,
    );

    fireEvent.change(screen.getByLabelText("Player"), { target: { value: "p1" } });

    expect(screen.getByText("Alice paid Bob")).toBeDefined();
    expect(screen.queryByText("Carol paid The bank")).toBeNull();
    // Alice started at 1,500.00 and paid 50.00, so this line left her at 1,450.00.
    expect(screen.getByText("Balance X1,450.00")).toBeDefined();
    expect(screen.getByText("1 of 2 movements")).toBeDefined();
  });

  it("filters by kind and can clear both filters", () => {
    render(
      <Ledger
        players={HISTORY_PLAYERS}
        currencySymbol={CURRENCY}
        transactions={[
          movement({
            id: "rent-1",
            kind: "rent",
            from_player_id: "p2",
            to_player_id: "p1",
            amount: 2500,
            created_at: "2026-12-13T10:05:00.000Z",
          }),
          movement({
            id: "pay-1",
            kind: "pay_player",
            from_player_id: "p1",
            to_player_id: "p2",
            amount: 5000,
            created_at: "2026-12-13T10:00:00.000Z",
          }),
        ]}
      />,
    );

    fireEvent.change(screen.getByLabelText("Kind"), { target: { value: "rent" } });

    expect(screen.getByText("Bob paid Alice")).toBeDefined();
    expect(screen.queryByText("Alice paid Bob")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(screen.getByText("Alice paid Bob")).toBeDefined();
  });

  it("collapses a collect into one group with its net effect", () => {
    render(
      <Ledger
        players={HISTORY_PLAYERS}
        currencySymbol={CURRENCY}
        transactions={[
          movement({
            id: "collect-2",
            kind: "collect",
            from_player_id: "p3",
            to_player_id: "p1",
            amount: 2000,
            batch_id: "batch-1",
            created_at: "2026-12-13T10:02:00.000Z",
          }),
          movement({
            id: "collect-1",
            kind: "collect",
            from_player_id: "p2",
            to_player_id: "p1",
            amount: 1000,
            batch_id: "batch-1",
            created_at: "2026-12-13T10:01:00.000Z",
          }),
        ]}
      />,
    );

    // One action: a collect of 10.00 and 20.00, net 30.00 to Alice.
    expect(screen.getByText("Net X30.00")).toBeDefined();
    expect(screen.getByText("2 movements · Hide")).toBeDefined();
    expect(screen.getByText("Bob paid Alice")).toBeDefined();
    expect(screen.getByText("Carol paid Alice")).toBeDefined();

    const panel = document.getElementById("batch-batch-1");
    expect(panel?.hidden).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: /Collect/ }));
    expect(panel?.hidden).toBe(true);
    expect(screen.getByText("2 movements · Show")).toBeDefined();

    fireEvent.click(screen.getByRole("button", { name: /Collect/ }));
    expect(panel?.hidden).toBe(false);
  });

  it("puts a reversal under its original and marks the original Reversed", () => {
    render(
      <Ledger
        players={HISTORY_PLAYERS}
        currencySymbol={CURRENCY}
        transactions={[
          // Newest first: the reversal is above the row it corrects.
          movement({
            id: "reversal-1",
            kind: "reversal",
            from_player_id: null,
            to_player_id: "p1",
            amount: 5000,
            reverses_transaction_id: "original-1",
            created_at: "2026-12-13T10:10:00.000Z",
          }),
          movement({
            id: "original-1",
            kind: "pay_bank",
            from_player_id: "p1",
            to_player_id: null,
            amount: 5000,
            created_at: "2026-12-13T10:00:00.000Z",
          }),
        ]}
      />,
    );

    // The original is struck through *and* carries the word.
    const originalParties = screen.getByText("Alice paid The bank");
    expect(originalParties.className).toContain("line-through");
    expect(screen.getByText("Reversed")).toBeDefined();

    // It sits above the reversal in the document, not in server order. Read the
    // list items, not the page text: the kind filter's own options say
    // "Reversal" near the top of the page.
    const items = screen.getAllByRole("listitem");
    expect(items[0].textContent).toContain("Alice paid The bank");
    expect(items[1].textContent).toContain("Reversal");
    expect(items[1].textContent).toContain("The bank paid Alice");
  });

  it("says when no money has moved", () => {
    render(<Ledger players={HISTORY_PLAYERS} currencySymbol={CURRENCY} transactions={[]} />);

    expect(screen.getByText("No money has moved yet.")).toBeDefined();
  });

  it("says when the filters match nothing", () => {
    render(
      <Ledger
        players={HISTORY_PLAYERS}
        currencySymbol={CURRENCY}
        transactions={[movement({ kind: "rent", amount: 2500 })]}
      />,
    );

    fireEvent.change(screen.getByLabelText("Kind"), { target: { value: "bankruptcy" } });

    expect(screen.getByText("No movements match those filters.")).toBeDefined();
  });
});
