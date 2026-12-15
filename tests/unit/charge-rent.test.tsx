import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { fireEvent } from "@testing-library/dom";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * §2 step 12 and §6.8: the charge-rent flow on the ledger screen.
 *
 * The rent route (Lane A, P4T-T04) is not on `main` yet, so the POST is answered
 * from §8's `RentResult` shape at the network layer. The amount *before*
 * confirming is `lib/rent.ts`'s `computeRent` — the same pure rule the route
 * uses — and these tests pin it against the printed deeds, not against a second
 * copy of the rule.
 *
 * `useSearchParams` is the only place the open space lives, so the mock is the
 * URL: the screen is told where the banker is by what browser they are on.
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
  RentResult,
  SpaceKind,
} from "@/lib/types";

const CURRENCY = "X";

/** The board's numbers for the spaces these tests charge rent on (§7). */
const STREETS: [number, string, string, number, number, number[]][] = [
  // [index, name, group, price, base rent, rents 1..4 then hotel]
  [1, "Mediterranean Avenue", "Brown", 6000, 200, [1000, 3000, 9000, 16000, 25000]],
  [3, "Baltic Avenue", "Brown", 6000, 400, [2000, 6000, 18000, 32000, 45000]],
  [6, "Oriental Avenue", "Light Blue", 10000, 600, [3000, 9000, 27000, 40000, 55000]],
  [8, "Vermont Avenue", "Light Blue", 10000, 600, [3000, 9000, 27000, 40000, 55000]],
  [9, "Connecticut Avenue", "Light Blue", 12000, 800, [4000, 10000, 30000, 45000, 60000]],
  [37, "Park Place", "Dark Blue", 35000, 3500, [17500, 50000, 110000, 130000, 150000]],
  [39, "Boardwalk", "Dark Blue", 40000, 5000, [20000, 60000, 140000, 170000, 200000]],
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

function space(
  index: number,
  name: string,
  kind: SpaceKind,
  group: string | null,
  price: number | null,
  base: number | null = null,
  rents: number[] = [],
): BoardSpaceRow {
  return {
    id: `us:${String(index).padStart(2, "0")}`,
    board_set: "us",
    space_index: index,
    name,
    kind,
    group_name: group,
    price,
    house_cost: kind === "street" ? (price ?? 0) / 5 : null,
    mortgage_value: price === null ? null : price / 2,
    rent_base: base,
    rent_1: rents[0] ?? null,
    rent_2: rents[1] ?? null,
    rent_3: rents[2] ?? null,
    rent_4: rents[3] ?? null,
    rent_hotel: rents[4] ?? null,
  };
}

/** The 40 spaces of the US set, in board order, in minor units. */
function board(): BoardSpaceRow[] {
  return [
    ...STREETS.map(([i, n, g, p, base, rents]) => space(i, n, "street", g, p, base, rents)),
    ...RAILROADS.map(([i, n]) => space(i, n, "railroad", "Station", 20000)),
    ...UTILITIES.map(([i, n]) => space(i, n, "utility", "Utility", 15000)),
    ...OTHERS.map(([i, n, k]) => space(i, n, k, null, null)),
  ].sort((a, b) => a.space_index - b.space_index);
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

const ALICE = player("p1", "Alice", 150000);
const BOB = player("p2", "Bob", 120000);
const PLAYERS = [ALICE, BOB];

type StubOptions = {
  status?: GameStatus;
  owners?: Record<string, string | null>;
  houses?: Record<string, number>;
  mortgaged?: string[];
  players?: PlayerCard[];
  /** What a successful charge returns as `RentResult.rent`, in minor units. */
  rent?: number;
  /** The rent route's refusal (§8's error envelope). */
  refuseWith?: { code: string; message: string };
};

function holdingsFrom(options: StubOptions): HoldingWithSpace[] {
  return SPACES.filter((item) => item.price !== null).map((item) => ({
    id: `holding-${item.id}`,
    game_id: "game-1",
    space_id: item.id,
    owner_player_id: options.owners?.[item.id] ?? null,
    houses: options.houses?.[item.id] ?? 0,
    mortgaged: options.mortgaged?.includes(item.id) ?? false,
    version: 1,
    space: item,
  }));
}

function detail(options: StubOptions) {
  return {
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
    players: options.players ?? PLAYERS,
    holdings: holdingsFrom(options),
    transactions: [],
  };
}

function jsonResponse(body: unknown, ok = true, status = 200) {
  return Promise.resolve({ ok, status, json: () => Promise.resolve(body) } as Response);
}

type RentCall = {
  url: string;
  body: {
    holdingId: string;
    payerPlayerId: string;
    diceTotal?: number;
    idempotencyKey: string;
  };
};

/**
 * Stubs the two reads and §8's rent route. The POST's answer is shaped like
 * `RentResult` from `lib/types.ts` — the shared contract, not a local copy.
 */
function stubLedger(options: StubOptions = {}) {
  const calls: RentCall[] = [];

  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        const body = JSON.parse(String(init.body)) as RentCall["body"];
        calls.push({ url, body });

        if (options.refuseWith !== undefined) {
          return jsonResponse({ error: options.refuseWith }, false, 422);
        }

        const spaceId = body.holdingId.replace(/^holding-/, "");
        const target = SPACES.find((item) => item.id === spaceId);
        const basis: "street" | "railroad" | "utility" =
          target?.kind === "railroad"
            ? "railroad"
            : target?.kind === "utility"
              ? "utility"
              : "street";

        const result: RentResult = {
          rent: options.rent ?? 0,
          working: {
            basis,
            ownedInGroup: basis === "street" ? 2 : 1,
            doubled: false,
            diceTotal: basis === "utility" ? (body.diceTotal ?? null) : null,
          },
          transaction: {
            id: "txn-rent",
            game_id: "game-1",
            kind: "rent",
            from_player_id: body.payerPlayerId,
            to_player_id: options.owners?.[spaceId] ?? null,
            amount: options.rent ?? 0,
            holding_id: body.holdingId,
            batch_id: null,
            memo: null,
            reverses_transaction_id: null,
            idempotency_key: body.idempotencyKey,
            created_by: "banker",
            created_at: "2026-12-13T09:40:00.000Z",
          },
        };

        return jsonResponse({ data: result });
      }

      if (url.startsWith("/api/boards/")) return jsonResponse({ data: SPACES });

      return jsonResponse({ data: detail(options) });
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

async function open(spaceId: string, options: StubOptions = {}) {
  search.value = `space=${spaceId}`;
  const calls = stubLedger(options);
  render(<LedgerPage />);
  await screen.findByRole("button", { name: "Charge rent" });
  return calls;
}

describe("the disabled reasons (§2 step 12, §6.8)", () => {
  it("says nobody owns the space, so there is no rent", async () => {
    await open("us:37");

    expect(screen.getByRole("button", { name: "Charge rent" })).toHaveProperty(
      "disabled",
      true,
    );
    expect(
      screen.getByText("Nobody owns that space, so there is no rent to collect."),
    ).toBeDefined();
  });

  it("says a mortgaged space charges nothing and never calls the route", async () => {
    const calls = await open("us:37", {
      owners: { "us:37": "p1" },
      mortgaged: ["us:37"],
    });

    const button = screen.getByRole("button", { name: "Charge rent" });
    expect(button).toHaveProperty("disabled", true);
    expect(screen.getByText("Mortgaged — no rent is due.")).toBeDefined();

    fireEvent.click(button);
    expect(calls).toHaveLength(0);
  });

  it("is disabled once the game has ended", async () => {
    await open("us:37", { status: "ended", owners: { "us:37": "p1" } });

    expect(screen.getByRole("button", { name: "Charge rent" })).toHaveProperty(
      "disabled",
      true,
    );
    expect(
      screen.getByText("This game has ended, so no rent is due."),
    ).toBeDefined();
  });

  it("does not offer the owner as a payer", async () => {
    await open("us:37", { owners: { "us:37": "p1" } });
    fireEvent.click(screen.getByRole("button", { name: "Charge rent" }));

    expect(screen.getByRole("button", { name: "Alice (owner)" })).toHaveProperty(
      "disabled",
      true,
    );
    expect(screen.getByRole("button", { name: "Bob" })).toHaveProperty("disabled", false);
  });
});

describe("how the amount was reached (§2 step 12, §6.8)", () => {
  it("shows a street's printed rent by houses, before confirming", async () => {
    const calls = await open("us:37", {
      owners: { "us:37": "p1" },
      houses: { "us:37": 2 },
      rent: 50000,
    });

    fireEvent.click(screen.getByRole("button", { name: "Charge rent" }));
    expect(screen.getByText("Who is paying the rent?")).toBeDefined();
    expect(calls).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: "Bob" }));

    // The working is the rule's: Park Place, two houses, the printed $500.
    expect(screen.getByText("Park Place, 2 houses, X500.00")).toBeDefined();
    expect(screen.getByText("Rent due")).toBeDefined();
    // Nothing has been written yet: the banker confirms first.
    expect(calls).toHaveLength(0);
    expect(screen.getByRole("button", { name: "Charge rent" })).toHaveProperty(
      "disabled",
      false,
    );
  });

  it("says when a full group doubles an unimproved lot", async () => {
    await open("us:01", {
      owners: { "us:01": "p1", "us:03": "p1" },
      rent: 400,
    });

    fireEvent.click(screen.getByRole("button", { name: "Charge rent" }));
    fireEvent.click(screen.getByRole("button", { name: "Bob" }));

    // The printed base is $2.00; the whole unmortgaged brown group makes it $4.00.
    expect(
      screen.getByText("Mediterranean Avenue, no houses, full group — doubled, X4.00"),
    ).toBeDefined();
  });

  it("follows the number of railroads the owner holds", async () => {
    await open("us:05", {
      owners: { "us:05": "p1", "us:15": "p1", "us:25": "p1" },
      rent: 10000,
    });

    fireEvent.click(screen.getByRole("button", { name: "Charge rent" }));
    fireEvent.click(screen.getByRole("button", { name: "Bob" }));

    expect(screen.getByText("Reading Railroad, 3 owned, X100.00")).toBeDefined();
  });

  it("asks a utility for the dice total before showing the amount", async () => {
    await open("us:28", { owners: { "us:28": "p1" }, rent: 3200 });

    fireEvent.click(screen.getByRole("button", { name: "Charge rent" }));

    // The dice total is asked for on a utility, and only there.
    expect(screen.getByLabelText("Dice total (2–12)")).toBeDefined();

    fireEvent.click(screen.getByRole("button", { name: "Bob" }));
    // Without a total there is no amount, and no confirmation.
    expect(screen.getByText(/enter a total of 2 to 12/)).toBeDefined();
    expect(screen.getByRole("button", { name: "Charge rent" })).toHaveProperty(
      "disabled",
      true,
    );

    fireEvent.change(screen.getByLabelText("Dice total (2–12)"), {
      target: { value: "8" },
    });

    // 4× the dice total, in the game's currency.
    expect(screen.getByText("Water Works, dice 8, X32.00")).toBeDefined();
    expect(screen.getByRole("button", { name: "Charge rent" })).toHaveProperty(
      "disabled",
      false,
    );
  });

  it("does not show a dice field on a street", async () => {
    await open("us:37", { owners: { "us:37": "p1" }, houses: { "us:37": 2 } });

    fireEvent.click(screen.getByRole("button", { name: "Charge rent" }));

    expect(screen.queryByLabelText(/Dice total/)).toBeNull();
  });
});

describe("the request (§8 POST /api/games/[id]/rent)", () => {
  it("sends the holding, the payer and one key — and no amount or dice on a street", async () => {
    const calls = await open("us:37", {
      owners: { "us:37": "p1" },
      houses: { "us:37": 2 },
      rent: 50000,
    });

    fireEvent.click(screen.getByRole("button", { name: "Charge rent" }));
    fireEvent.click(screen.getByRole("button", { name: "Bob" }));
    fireEvent.click(screen.getByRole("button", { name: "Charge rent" }));

    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0].url).toBe("/api/games/game-1/rent");
    expect(calls[0].body).toEqual({
      holdingId: "holding-us:37",
      payerPlayerId: "p2",
      idempotencyKey: expect.any(String),
    });
    // §9 rule 4: no amount is sent. §6.8: a street sends no dice total.
    expect(calls[0].body).not.toHaveProperty("amount");
    expect(calls[0].body).not.toHaveProperty("diceTotal");
    expect(calls[0].body.idempotencyKey.length).toBeGreaterThan(0);

    expect(
      await screen.findByText("Bob paid Alice X500.00 rent for Park Place."),
    ).toBeDefined();
  });

  it("sends the dice total on a utility, and nothing else", async () => {
    const calls = await open("us:28", { owners: { "us:28": "p1" }, rent: 3200 });

    fireEvent.click(screen.getByRole("button", { name: "Charge rent" }));
    fireEvent.click(screen.getByRole("button", { name: "Bob" }));
    fireEvent.change(screen.getByLabelText("Dice total (2–12)"), {
      target: { value: "8" },
    });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Charge rent" })).toHaveProperty(
        "disabled",
        false,
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "Charge rent" }));

    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0].url).toBe("/api/games/game-1/rent");
    expect(calls[0].body).toEqual({
      holdingId: "holding-us:28",
      payerPlayerId: "p2",
      diceTotal: 8,
      idempotencyKey: expect.any(String),
    });
    expect(calls[0].body).not.toHaveProperty("amount");
  });

  it("writes one request with one key when Confirm is tapped twice", async () => {
    const calls = await open("us:37", {
      owners: { "us:37": "p1" },
      houses: { "us:37": 2 },
      rent: 50000,
    });

    fireEvent.click(screen.getByRole("button", { name: "Charge rent" }));
    fireEvent.click(screen.getByRole("button", { name: "Bob" }));
    const confirm = screen.getByRole("button", { name: "Charge rent" });
    fireEvent.click(confirm);
    fireEvent.click(confirm);

    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0].body.idempotencyKey).toEqual(expect.any(String));
  });

  it("shows a 422 in the server's own words and leaves the charge open to retry", async () => {
    const calls = await open("us:28", {
      owners: { "us:28": "p1" },
      refuseWith: {
        code: "rule_refused",
        message: "A utility's rent needs the dice total before it can be charged.",
      },
    });

    fireEvent.click(screen.getByRole("button", { name: "Charge rent" }));
    fireEvent.click(screen.getByRole("button", { name: "Bob" }));
    fireEvent.change(screen.getByLabelText("Dice total (2–12)"), {
      target: { value: "8" },
    });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Charge rent" })).toHaveProperty(
        "disabled",
        false,
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "Charge rent" }));

    expect(await screen.findByRole("alert")).toHaveProperty(
      "textContent",
      "A utility's rent needs the dice total before it can be charged.",
    );
    expect(calls).toHaveLength(1);
    // The flow stays open, with its dice total, so the banker can retry.
    expect(screen.getByLabelText("Dice total (2–12)")).toBeDefined();
    expect(screen.getByRole("button", { name: "Charge rent" })).toHaveProperty(
      "disabled",
      false,
    );
  });
});
