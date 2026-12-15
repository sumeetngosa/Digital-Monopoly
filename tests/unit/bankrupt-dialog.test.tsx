import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { fireEvent } from "@testing-library/dom";
import { afterEach, describe, expect, it, vi } from "vitest";

const { replace } = vi.hoisted(() => ({ replace: vi.fn() }));

vi.mock("next/navigation", () => ({
  useParams: () => ({ id: "game-1" }),
  useRouter: () => ({ replace }),
}));

/**
 * §2 step 16 and §6.9: the Bankrupt dialog.
 *
 * The bankruptcy route is on `main`; the dialog is still tested against its own
 * props here — the creditor picker, the cash and property it says will move,
 * and one confirmation per press. The table's exact POST is pinned in the
 * second half once the control is wired.
 */

import TablePage from "@/app/(app)/games/[id]/page";
import { BankruptDialog } from "@/components/bankrupt-dialog";
import type {
  GameDetail,
  HoldingWithSpace,
  PlayerCard,
  SpaceKind,
  TransactionRow,
} from "@/lib/types";

const CURRENCY = "X";

function person(
  id: string,
  name: string,
  options: { balance?: number; bankrupt?: boolean } = {},
): PlayerCard {
  const balance = options.balance ?? 150000;

  return {
    id,
    game_id: "game-1",
    name,
    token: "top hat",
    colour: "#123456",
    sort_order: 0,
    starting_balance: 150000,
    status: options.bankrupt ? "bankrupt" : "active",
    bankrupt_to_player_id: null,
    created_at: "2026-12-13T09:00:00.000Z",
    balance,
    is_negative: balance < 0,
  };
}

function space(id: string, name: string, kind: SpaceKind = "street") {
  return {
    id,
    board_set: "us" as const,
    space_index: 39,
    name,
    kind,
    group_name: kind === "street" ? "Dark Blue" : "Station",
    price: 40000,
    house_cost: kind === "street" ? 20000 : null,
    mortgage_value: 20000,
    rent_base: 5000,
    rent_1: null,
    rent_2: null,
    rent_3: null,
    rent_4: null,
    rent_hotel: null,
  };
}

function holding(
  owner: string,
  target: ReturnType<typeof space>,
  houses = 0,
  mortgaged = false,
): HoldingWithSpace {
  return {
    id: `holding-${target.id}`,
    game_id: "game-1",
    space_id: target.id,
    owner_player_id: owner,
    houses,
    mortgaged,
    version: 1,
    space: target,
  };
}

const ALICE = person("p1", "Alice");
const BOB = person("p2", "Bob");
const CAROL = person("p3", "Carol", { bankrupt: true });
const DAN = person("p9", "Dan", { balance: -12000 });

const PLAYERS = [ALICE, BOB, CAROL, DAN];

const HOLDINGS = [
  holding("p9", space("us:39", "Boardwalk"), 5),
  holding("p9", space("us:37", "Park Place"), 2),
  holding("p1", space("us:05", "Reading Railroad", "railroad")),
];

function renderDialog(options: {
  player?: PlayerCard | null;
  holdings?: HoldingWithSpace[];
  gameStatus?: "setup" | "active" | "ended";
  busy?: boolean;
  failure?: string | null;
  onConfirm?: (creditor: string | null, key: string) => void;
}) {
  return render(
    <BankruptDialog
      open
      onOpenChange={vi.fn()}
      player={options.player === undefined ? DAN : options.player}
      players={PLAYERS}
      holdings={options.holdings ?? HOLDINGS}
      currencySymbol={CURRENCY}
      gameStatus={options.gameStatus ?? "active"}
      busy={options.busy ?? false}
      failure={options.failure ?? null}
      onConfirm={options.onConfirm ?? vi.fn()}
    />,
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("the Bankrupt dialog (§2 step 16, §6.9)", () => {
  it("offers the bank and every other active player as creditor", () => {
    renderDialog({});

    expect(screen.getByRole("button", { name: "The bank" })).toBeDefined();
    expect(screen.getByRole("button", { name: "Alice" })).toBeDefined();
    expect(screen.getByRole("button", { name: "Bob" })).toBeDefined();
    // The player going out and an out player are not creditors.
    expect(screen.queryByRole("button", { name: "Dan" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Carol" })).toBeNull();
  });

  it("says what moves: the debt absorbed and every space with its houses", () => {
    renderDialog({});
    fireEvent.click(screen.getByRole("button", { name: "Bob" }));

    expect(screen.getByText("Dan is X120.00 short; Bob absorbs the debt.")).toBeDefined();
    expect(screen.getByText("Boardwalk — a hotel")).toBeDefined();
    expect(screen.getByText("Park Place — 2 houses")).toBeDefined();
    // Only Dan's spaces move.
    expect(screen.queryByText(/Reading Railroad/)).toBeNull();
  });

  it("says the bank absorbs a negative balance when the bank is chosen", () => {
    renderDialog({});
    fireEvent.click(screen.getByRole("button", { name: "The bank" }));

    expect(
      screen.getByText("Dan is X120.00 short; the bank absorbs the debt."),
    ).toBeDefined();
  });

  it("sends the player, the creditor and one key; one press is one call", () => {
    const onConfirm = vi.fn();
    renderDialog({ onConfirm });

    fireEvent.click(screen.getByRole("button", { name: "Bob" }));
    const confirm = screen.getByRole("button", { name: "Declare bankruptcy" });
    fireEvent.click(confirm);
    fireEvent.click(confirm);

    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onConfirm).toHaveBeenCalledWith("p2", expect.any(String));
  });

  it("sends a null creditor for the bank", () => {
    const onConfirm = vi.fn();
    renderDialog({ onConfirm });

    fireEvent.click(screen.getByRole("button", { name: "The bank" }));
    fireEvent.click(screen.getByRole("button", { name: "Declare bankruptcy" }));

    expect(onConfirm).toHaveBeenCalledWith(null, expect.any(String));
  });

  it("says a player with no spaces owns none", () => {
    renderDialog({ player: person("p8", "Eve"), holdings: [] });

    expect(screen.getByText("Eve owns no spaces.")).toBeDefined();
  });

  it("shows the server's refusal readably", () => {
    renderDialog({ failure: "That player is already out of the game." });

    expect(screen.getByRole("alert")).toHaveProperty(
      "textContent",
      "That player is already out of the game.",
    );
  });

  it("refuses to open on an ended game", () => {
    renderDialog({ gameStatus: "ended" });

    expect(screen.getByText("This game has ended, so nobody can go out.")).toBeDefined();
    expect(screen.queryByRole("button", { name: "Declare bankruptcy" })).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// The table's write: §8 `POST /api/games/[id]/bankruptcy`.
// ---------------------------------------------------------------------------

const BOARD = [space("us:39", "Boardwalk"), space("us:37", "Park Place"), space("us:05", "Reading Railroad", "railroad")];

function playersFor(danBankrupt: boolean): PlayerCard[] {
  return PLAYERS.map((player) =>
    player.id === "p9"
      ? {
          ...player,
          status: danBankrupt ? "bankrupt" : "active",
          balance: danBankrupt ? 0 : player.balance,
          is_negative: danBankrupt ? false : player.balance < 0,
        }
      : player,
  );
}

function holdingsFor(danBankrupt: boolean): HoldingWithSpace[] {
  if (!danBankrupt) return HOLDINGS;

  return HOLDINGS.map((entry) =>
    entry.owner_player_id === "p9" ? { ...entry, owner_player_id: "p2" } : entry,
  );
}

function tableDetail(danBankrupt: boolean): GameDetail {
  return {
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
    players: playersFor(danBankrupt),
    holdings: holdingsFor(danBankrupt),
    transactions: [] as TransactionRow[],
  };
}

function jsonResponse(body: unknown, ok = true, status = 200) {
  return Promise.resolve({ ok, status, json: () => Promise.resolve(body) } as Response);
}

function stubBankruptcy(options: { refuseWith?: { code: string; message: string } } = {}) {
  const calls: { url: string; body: unknown }[] = [];
  let danBankrupt = false;

  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        const body = JSON.parse(String(init.body));
        calls.push({ url, body });

        if (options.refuseWith !== undefined) {
          return jsonResponse({ error: options.refuseWith }, false, 422);
        }

        danBankrupt = true;
        return jsonResponse({ data: { transactions: [], holdings: [], balances: [] } });
      }

      if (url.startsWith("/api/boards/")) return jsonResponse({ data: BOARD });

      return jsonResponse({ data: tableDetail(danBankrupt) });
    }),
  );

  return calls;
}

describe("the table's bankruptcy request (§8)", () => {
  it("posts the player, the creditor and one key, then greys the card", async () => {
    const calls = stubBankruptcy();
    render(<TablePage />);

    await screen.findByRole("heading", { name: "Christmas 2026" });
    fireEvent.click(screen.getByRole("button", { name: "Bankrupt Dan" }));

    const dialog = screen.getByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Bob" }));
    expect(
      within(dialog).getByText("Dan is X120.00 short; Bob absorbs the debt."),
    ).toBeDefined();
    fireEvent.click(within(dialog).getByRole("button", { name: "Declare bankruptcy" }));

    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0].url).toBe("/api/games/game-1/bankruptcy");
    expect(calls[0].body).toEqual({
      playerId: "p9",
      creditorPlayerId: "p2",
      idempotencyKey: expect.any(String),
    });
    // No amount and no property list cross the wire.
    expect(calls[0].body).not.toHaveProperty("amount");
    expect(calls[0].body).not.toHaveProperty("holdings");

    // The re-read greys Dan's card and takes the footer action away.
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Bankrupt Dan" })).toBeNull(),
    );
    expect(screen.getAllByText("Out").length).toBeGreaterThanOrEqual(2);
  });

  it("sends one request on a double tap", async () => {
    const calls = stubBankruptcy();
    render(<TablePage />);

    await screen.findByRole("heading", { name: "Christmas 2026" });
    fireEvent.click(screen.getByRole("button", { name: "Bankrupt Dan" }));

    const dialog = screen.getByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "The bank" }));
    const confirm = within(dialog).getByRole("button", { name: "Declare bankruptcy" });
    fireEvent.click(confirm);
    fireEvent.click(confirm);

    await waitFor(() => expect(calls).toHaveLength(1));
  });

  it("shows a 422 in the server's own words", async () => {
    const calls = stubBankruptcy({
      refuseWith: { code: "rule_refused", message: "That player is already out of the game." },
    });
    render(<TablePage />);

    await screen.findByRole("heading", { name: "Christmas 2026" });
    fireEvent.click(screen.getByRole("button", { name: "Bankrupt Dan" }));

    const dialog = screen.getByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "The bank" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Declare bankruptcy" }));

    expect(await screen.findByRole("alert")).toHaveProperty(
      "textContent",
      "That player is already out of the game.",
    );
    expect(calls).toHaveLength(1);
  });
});
