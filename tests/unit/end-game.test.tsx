import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { fireEvent } from "@testing-library/dom";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * §2 step 17 and §6.9: ending the game, naming the winner, and the frozen table.
 *
 * The PATCH route is already on `main`; these tests pin the body the screen
 * sends — `{ status: "ended", winnerPlayerId }` — against a stubbed `fetch`
 * answering §8's envelope. The re-read after the write is the stub's own state,
 * so the ended table the test sees is the server's.
 */

const { replace, search } = vi.hoisted(() => ({
  replace: vi.fn(),
  search: { value: "" },
}));

vi.mock("next/navigation", () => ({
  useParams: () => ({ id: "game-1" }),
  useRouter: () => ({ replace }),
  useSearchParams: () => new URLSearchParams(search.value),
}));

import TablePage from "@/app/(app)/games/[id]/page";
import BankPage from "@/app/(app)/games/[id]/bank/page";
import LedgerPage from "@/app/(app)/games/[id]/ledger/page";
import type {
  BoardSpaceRow,
  GameRow,
  GameStatus,
  PlayerCard,
  SpaceKind,
  UpdateGameRequest,
} from "@/lib/types";

const CURRENCY = "X";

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

const MEDITERRANEAN = space(1, "Mediterranean Avenue", "street", "Brown", 6000);

const SPACES = [space(0, "GO", "go", null, null), MEDITERRANEAN];

const HOLDING = {
  id: "holding-us:01",
  game_id: "game-1",
  space_id: "us:01",
  owner_player_id: "p1",
  houses: 0,
  mortgaged: false,
  version: 1,
  space: MEDITERRANEAN,
};

function player(id: string, name: string, bankrupt = false): PlayerCard {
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
    balance: 150000,
    is_negative: false,
  };
}

const PLAYERS = [player("p1", "Alice"), player("p2", "Bob"), player("p3", "Carol", true)];

function gameRow(status: GameStatus, winner: string | null): GameRow {
  return {
    id: "game-1",
    host_id: "banker",
    name: "Christmas 2026",
    board_set: "us",
    currency_symbol: CURRENCY,
    starting_balance: 150000,
    status,
    winner_player_id: winner,
    created_at: "2026-12-13T09:00:00.000Z",
    updated_at: "2026-12-13T09:30:00.000Z",
    ended_at: status === "ended" ? "2026-12-13T10:00:00.000Z" : null,
  };
}

function detail(status: GameStatus, winner: string | null, players: PlayerCard[]) {
  return {
    game: gameRow(status, winner),
    players,
    holdings: [HOLDING],
    transactions: [],
  };
}

function jsonResponse(body: unknown, ok = true, status = 200) {
  return Promise.resolve({ ok, status, json: () => Promise.resolve(body) } as Response);
}

type StubOptions = {
  status?: GameStatus;
  winner?: string | null;
  players?: PlayerCard[];
  /** The PATCH's refusal, shown in the dialog. */
  patchRefuseWith?: { code: string; message: string };
};

/**
 * Stubs the reads and the PATCH. The stub's status and winner change on a
 * successful PATCH, so the screen's re-read sees what the server would have
 * written.
 */
function stubGame(options: StubOptions = {}) {
  const patches: UpdateGameRequest[] = [];
  let status = options.status ?? "active";
  let winner = options.winner ?? null;

  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      if (init?.method === "PATCH") {
        const body = JSON.parse(String(init.body)) as UpdateGameRequest;
        patches.push(body);

        if (options.patchRefuseWith !== undefined) {
          return jsonResponse({ error: options.patchRefuseWith }, false, 409);
        }

        status = "ended";
        winner = body.winnerPlayerId ?? winner;

        return jsonResponse({ data: gameRow(status, winner) });
      }

      if (url.startsWith("/api/boards/")) return jsonResponse({ data: SPACES });

      return jsonResponse({ data: detail(status, winner, options.players ?? PLAYERS) });
    }),
  );

  return patches;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  search.value = "";
});

describe("ending the game (§2 step 17, §6.9)", () => {
  it("picks the winner from the players and sends one PATCH with the exact body", async () => {
    const patches = stubGame();
    render(<TablePage />);

    await screen.findAllByText("Alice");
    fireEvent.click(screen.getByRole("button", { name: "End game" }));

    expect(screen.getByRole("dialog")).toBeDefined();
    // The dialog says what ending does before it does it.
    expect(screen.getByText(/The table freezes; the ledger stays readable/)).toBeDefined();
    // A bankrupt player is out and cannot be picked.
    expect(screen.getByRole("button", { name: "Carol (out)" })).toHaveProperty(
      "disabled",
      true,
    );

    fireEvent.click(screen.getByRole("button", { name: "Alice" }));
    fireEvent.click(screen.getByRole("button", { name: "End the game" }));

    await waitFor(() => expect(patches).toHaveLength(1));
    expect(patches[0]).toEqual({ status: "ended", winnerPlayerId: "p1" });

    // The re-read is the server's: the winner is named and the table is frozen.
    expect(await screen.findByText("Alice won the game.")).toBeDefined();
    expect(
      screen.getByText("The table is frozen; the ledger stays readable in History."),
    ).toBeDefined();
    expect(screen.getByRole("button", { name: "End game" })).toHaveProperty(
      "disabled",
      true,
    );
  });

  it("sends one request when the confirm is tapped twice", async () => {
    const patches = stubGame();
    render(<TablePage />);

    await screen.findAllByText("Alice");
    fireEvent.click(screen.getByRole("button", { name: "End game" }));
    fireEvent.click(screen.getByRole("button", { name: "Alice" }));

    const confirm = screen.getByRole("button", { name: "End the game" });
    fireEvent.click(confirm);
    fireEvent.click(confirm);

    await waitFor(() => expect(patches).toHaveLength(1));
  });

  it("shows the server's refusal and keeps the dialog open", async () => {
    const patches = stubGame({
      patchRefuseWith: { code: "conflict", message: "That game has already ended." },
    });
    render(<TablePage />);

    await screen.findAllByText("Alice");
    fireEvent.click(screen.getByRole("button", { name: "End game" }));
    fireEvent.click(screen.getByRole("button", { name: "Alice" }));
    fireEvent.click(screen.getByRole("button", { name: "End the game" }));

    expect(await screen.findByRole("alert")).toHaveProperty(
      "textContent",
      "That game has already ended.",
    );
    expect(screen.getByRole("dialog")).toBeDefined();
    expect(patches).toHaveLength(1);
  });
});

describe("the frozen table (§2 step 17)", () => {
  it("names the winner and disables every write control with its reason", async () => {
    stubGame({ status: "ended", winner: "p2" });
    render(<TablePage />);

    expect(await screen.findByText("Bob won the game.")).toBeDefined();
    expect(
      screen.getByText("The table is frozen; the ledger stays readable in History."),
    ).toBeDefined();

    // Bank is a disabled control now, not a link to the unit.
    expect(screen.getByRole("button", { name: "Bank" })).toHaveProperty("disabled", true);
    expect(screen.queryByRole("link", { name: "Bank" })).toBeNull();
    expect(screen.getByText("This game has ended, so no money can move.")).toBeDefined();

    // Ending again is not offered.
    expect(screen.getByRole("button", { name: "End game" })).toHaveProperty(
      "disabled",
      true,
    );
    expect(screen.getByText("This game has already ended.")).toBeDefined();
  });

  it("makes the space detail and the rent flow read-only", async () => {
    search.value = "space=us:01";
    stubGame({ status: "ended", winner: "p1" });
    render(<LedgerPage />);

    expect(
      await screen.findByRole("heading", { name: "Mediterranean Avenue" }),
    ).toBeDefined();
    expect(
      screen.getByText("This game has ended. The ledger is readable; nothing can change."),
    ).toBeDefined();

    // Buy and the five changes say why they cannot run.
    expect(screen.getByRole("button", { name: "Buy for X60.00" })).toHaveProperty(
      "disabled",
      true,
    );
    expect(screen.getAllByText("This game has ended.").length).toBeGreaterThan(0);

    // The rent flow is closed with its own sentence.
    expect(screen.getByText("This game has ended, so no rent is due.")).toBeDefined();
    expect(screen.getByRole("button", { name: "Charge rent" })).toHaveProperty(
      "disabled",
      true,
    );
  });

  it("shows the frozen message on the bank screen instead of the keypad", async () => {
    stubGame({ status: "ended" });
    render(<BankPage />);

    expect(
      await screen.findByText(
        "This game has ended, so the banking unit is closed. The ledger stays readable in History.",
      ),
    ).toBeDefined();
    expect(screen.queryByRole("group", { name: "Keypad" })).toBeNull();
    expect(screen.queryByText("PAY IN")).toBeNull();
  });

  it("says a game that has not started has no unit either", async () => {
    stubGame({ status: "setup" });
    render(<BankPage />);

    expect(
      await screen.findByText(
        "This game has not started yet, so the banking unit is closed.",
      ),
    ).toBeDefined();
    expect(screen.queryByRole("group", { name: "Keypad" })).toBeNull();
  });
});
