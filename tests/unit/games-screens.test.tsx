import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { fireEvent } from "@testing-library/dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The Games list and the Setup screen, against a stubbed `fetch` returning §8's
 * envelope. Nothing here reaches a real route: the API is Lane A's and is not
 * merged, which is exactly why the screens are built against the documented
 * shape and checked against it here.
 */

const { push } = vi.hoisted(() => ({ push: vi.fn() }));

vi.mock("next/navigation", () => ({
  useParams: () => ({ id: "game-1" }),
  useRouter: () => ({ push }),
}));

import GamesPage from "@/app/(app)/games/page";
import NewGamePage from "@/app/(app)/games/new/page";
import SetupPage from "@/app/(app)/games/[id]/setup/page";
import { PLAYER_COLOUR_TOKENS } from "@/components/player-colour-picker";

const CURRENCY = "X";

function game(overrides: Record<string, unknown> = {}) {
  return {
    id: "game-1",
    host_id: "banker",
    name: "Christmas 2026",
    board_set: "us",
    currency_symbol: CURRENCY,
    starting_balance: 150000,
    status: "setup",
    winner_player_id: null,
    created_at: "2026-12-13T09:00:00.000Z",
    updated_at: "2026-12-13T09:30:00.000Z",
    ended_at: null,
    ...overrides,
  };
}

function player(name: string, token: string) {
  return {
    id: `player-${name}`,
    game_id: "game-1",
    name,
    token,
    colour: "#123456",
    sort_order: 0,
    starting_balance: 150000,
    status: "active",
    bankrupt_to_player_id: null,
    created_at: "2026-12-13T09:00:00.000Z",
    balance: 150000,
    is_negative: false,
  };
}

function jsonResponse(body: unknown, ok = true, status = 200) {
  return Promise.resolve({
    ok,
    status,
    json: () => Promise.resolve(body),
  } as Response);
}

/** Answers every call with the §8 envelope, and records what was asked. */
function stubFetch(handler: (url: string, init?: RequestInit) => unknown) {
  const calls: { url: string; init?: RequestInit }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return handler(url, init);
    }),
  );
  return calls;
}

beforeEach(() => {
  // jsdom does not resolve custom properties out of a stylesheet, so the
  // palette is stubbed the way the browser would answer. The picker's job is to
  // ask for the tokens by name; that is what this pins.
  vi.stubGlobal("getComputedStyle", () => ({
    getPropertyValue: (token: string) => (token.startsWith("--player-") ? "#123456" : ""),
  }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("the Games screen", () => {
  it("lists the banker's games with the board set, the player count and last played", async () => {
    stubFetch(() =>
      jsonResponse({ data: [{ ...game(), player_count: 3 }] }),
    );
    render(<GamesPage />);

    expect(await screen.findByText("Christmas 2026")).toBeDefined();
    expect(screen.getByText(/US \(X\) · 3 players/)).toBeDefined();
    expect(screen.getByText("Not started")).toBeDefined();
    expect(screen.getByRole("link", { name: "Set up" })).toBeDefined();
  });

  it("sends a game still in setup to Setup, and one in play to the table", async () => {
    stubFetch(() =>
      jsonResponse({
        data: [
          { ...game({ id: "a", name: "Fresh", status: "setup" }), player_count: 0 },
          { ...game({ id: "b", name: "Running", status: "active" }), player_count: 4 },
        ],
      }),
    );
    render(<GamesPage />);

    expect((await screen.findByRole("link", { name: "Set up" })).getAttribute("href")).toBe(
      "/games/a/setup",
    );
    expect(screen.getByRole("link", { name: "Open" }).getAttribute("href")).toBe("/games/b");
  });

  it("explains what the app is in one sentence when there are no games", async () => {
    stubFetch(() => jsonResponse({ data: [] }));
    render(<GamesPage />);

    const sentence = await screen.findByText(/keeps a game night/);
    expect(sentence.textContent).toContain("The Banking Unit");
    expect(screen.getAllByRole("link", { name: "New game" }).length).toBeGreaterThan(0);
  });

  it("shows the server's own message when the read fails", async () => {
    stubFetch(() =>
      jsonResponse({ error: { code: "no_session", message: "Sign in again to see your games." } }, false, 401),
    );
    render(<GamesPage />);

    expect(await screen.findByRole("alert")).toHaveProperty(
      "textContent",
      "Sign in again to see your games.",
    );
    expect(screen.getByRole("button", { name: "Try again" })).toBeDefined();
  });
});

describe("the Setup screen", () => {
  function stubGame(players: ReturnType<typeof player>[]) {
    return stubFetch((url, init) => {
      if (init?.method === "POST") return jsonResponse({ data: players[0] });
      if (init?.method === "PATCH") return jsonResponse({ data: game({ status: "active" }) });
      return jsonResponse({ data: { game: game(), players, holdings: [], transactions: [] } });
    });
  }

  it("refuses a ninth player with §6.3's reason", async () => {
    const eight = ["top hat", "thimble", "boot", "battleship", "racecar", "dog", "cat", "wheelbarrow"];
    stubGame(eight.map((token, index) => player(`P${index}`, token)));
    render(<SetupPage />);

    expect(await screen.findByText("P0")).toBeDefined();
    expect(screen.getByRole("button", { name: "Add player" })).toHaveProperty("disabled", true);
    expect(screen.getByText("The board has eight tokens.")).toBeDefined();
  });

  it("refuses a duplicate name with a readable reason", async () => {
    stubGame([player("Alice", "top hat")]);
    render(<SetupPage />);

    const name = await screen.findByLabelText("Name");
    fireEvent.change(name, { target: { value: "Alice" } });

    expect(screen.getByText("Another player at this table already has that name.")).toBeDefined();
    expect(screen.getByRole("button", { name: "Add player" })).toHaveProperty("disabled", true);
  });

  it("does not offer a token already at the table", async () => {
    stubGame([player("Alice", "top hat")]);
    render(<SetupPage />);

    await screen.findByText("Alice");
    const taken = screen.getByRole("radio", { name: /Top hat/ }) as HTMLInputElement;
    expect(taken.disabled).toBe(true);
    expect(screen.getByRole("radio", { name: /Thimble/ })).toHaveProperty("disabled", false);
  });

  it("asks for a token and a colour before it will add anyone", async () => {
    stubGame([]);
    render(<SetupPage />);

    const name = await screen.findByLabelText("Name");
    fireEvent.change(name, { target: { value: "Bob" } });
    expect(screen.getByText("Choose a token.")).toBeDefined();

    fireEvent.click(screen.getByRole("radio", { name: /Boot/ }));
    expect(screen.getByText("Choose a colour.")).toBeDefined();

    fireEvent.click(screen.getByRole("radio", { name: /Teal/ }));
    expect(screen.getByRole("button", { name: "Add player" })).toHaveProperty("disabled", false);
  });

  it("sends the chosen colour as the hex the stylesheet resolved", async () => {
    const calls = stubGame([]);
    render(<SetupPage />);

    fireEvent.change(await screen.findByLabelText("Name"), { target: { value: "Bob" } });
    fireEvent.click(screen.getByRole("radio", { name: /Boot/ }));
    fireEvent.click(screen.getByRole("radio", { name: /Teal/ }));
    fireEvent.click(screen.getByRole("button", { name: "Add player" }));

    await waitFor(() => {
      const post = calls.find((call) => call.init?.method === "POST");
      expect(post?.url).toBe("/api/games/game-1/players");
      expect(JSON.parse(String(post?.init?.body))).toEqual({
        name: "Bob",
        token: "boot",
        colour: "#123456",
      });
    });
  });

  it("starts the game through §8's PATCH, and only once", async () => {
    const calls = stubGame([player("Alice", "top hat")]);
    render(<SetupPage />);

    const start = await screen.findByRole("button", { name: "Start game" });
    fireEvent.click(start);
    fireEvent.click(start);

    await waitFor(() => {
      const patches = calls.filter((call) => call.init?.method === "PATCH");
      expect(patches).toHaveLength(1);
      expect(JSON.parse(String(patches[0]?.init?.body))).toEqual({ status: "active" });
    });
  });

  it("shows the server's message when the game cannot be read", async () => {
    stubFetch(() =>
      jsonResponse({ error: { code: "not_found", message: "That game is not here." } }, false, 404),
    );
    render(<SetupPage />);

    expect(await screen.findByRole("alert")).toHaveProperty("textContent", "That game is not here.");
  });

  it("knows all eight of §13's player colours", () => {
    expect(PLAYER_COLOUR_TOKENS).toHaveLength(8);
  });
});

describe("the New game screen", () => {
  function space(set: string, index: number, name: string, price: number) {
    return {
      id: `${set}:${index}`,
      board_set: set,
      space_index: index,
      name,
      kind: "street",
      group_name: "brown",
      price,
      house_cost: 5000,
      mortgage_value: 3000,
      rent_base: 200,
      rent_1: 1000,
      rent_2: 3000,
      rent_3: 9000,
      rent_4: 16000,
      rent_hotel: 25000,
    };
  }

  function stubBoards() {
    return stubFetch((url, init) => {
      // Creating the game is a different route from reading a board.
      if (init?.method === "POST") return jsonResponse({ data: game() });

      return jsonResponse({
        data: url.endsWith("/us")
          ? [space("us", 1, "Mediterranean Avenue", 6000), space("us", 39, "Boardwalk", 40000)]
          : [space("uk", 1, "Old Kent Road", 6000), space("uk", 39, "Mayfair", 40000)],
      });
    });
  }

  it("shows each set with a price example taken from the board", async () => {
    stubBoards();
    render(<NewGamePage />);

    // The `.` stands where the currency symbol goes: the symbols are asserted
    // where they live, and this file holds none.
    expect(await screen.findByText(/Mediterranean Avenue .60\.00 → Boardwalk .400\.00/)).toBeDefined();
    expect(screen.getByText(/Old Kent Road .60\.00 → Mayfair .400\.00/)).toBeDefined();
  });

  it("asks for a name and a set before it will create anything", async () => {
    stubBoards();
    render(<NewGamePage />);

    const name = await screen.findByLabelText("Name");
    expect(screen.getByText("Give the game a name.")).toBeDefined();

    fireEvent.change(name, { target: { value: "Christmas 2026" } });
    expect(screen.getByText("Choose a board set.")).toBeDefined();

    fireEvent.click(screen.getByRole("radio", { name: /UK/ }));
    expect(screen.getByRole("button", { name: "Create game" })).toHaveProperty("disabled", false);
  });

  it("creates the game through §8 and goes to Setup", async () => {
    const calls = stubBoards();
    render(<NewGamePage />);

    fireEvent.change(await screen.findByLabelText("Name"), { target: { value: "Christmas 2026" } });
    fireEvent.click(screen.getByRole("radio", { name: /US/ }));
    fireEvent.click(screen.getByRole("button", { name: "Create game" }));

    await waitFor(() => {
      const post = calls.find((call) => call.init?.method === "POST");
      expect(post?.url).toBe("/api/games");
      expect(JSON.parse(String(post?.init?.body))).toEqual({
        name: "Christmas 2026",
        boardSet: "us",
      });
    });

    // §2 step 4: a new game is in `setup`, so that is where the banker lands.
    await waitFor(() => expect(push).toHaveBeenCalledWith("/games/game-1/setup"));
  });

  it("still offers the sets when a board will not load", async () => {
    stubFetch(() =>
      jsonResponse({ error: { code: "not_found", message: "No such board." } }, false, 404),
    );
    render(<NewGamePage />);

    expect(await screen.findByRole("alert")).toHaveProperty("textContent", "No such board.");
  });
});

describe("the starting balance", () => {
  function stubGameWithBalance() {
    return stubFetch((url, init) => {
      if (init?.method === "PATCH" && url.startsWith("/api/players/"))
        return jsonResponse({ data: player("Alice", "top hat") });
      if (init?.method === "PATCH") return jsonResponse({ data: game({ status: "active" }) });
      return jsonResponse({
        data: { game: game(), players: [player("Alice", "top hat")], holdings: [], transactions: [] },
      });
    });
  }

  it("sends the parsed amount, in minor units, to §8", async () => {
    const calls = stubGameWithBalance();
    render(<SetupPage />);

    const field = await screen.findByLabelText("Starting balance");
    expect((field as HTMLInputElement).value).toBe("X1,500.00");

    fireEvent.change(field, { target: { value: "1,750.50" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => {
      const patch = calls.find((call) => call.url.startsWith("/api/players/"));
      expect(patch?.url).toBe("/api/players/player-Alice");
      expect(JSON.parse(String(patch?.init?.body))).toEqual({ startingBalance: 175050 });
    });
  });

  it("refuses what is not an amount of money, rather than sending it", async () => {
    const calls = stubGameWithBalance();
    render(<SetupPage />);

    const field = await screen.findByLabelText("Starting balance");
    fireEvent.change(field, { target: { value: "fifteen hundred" } });

    expect(screen.getByText("That is not an amount of money.")).toBeDefined();
    expect(screen.getByRole("button", { name: "Save" })).toHaveProperty("disabled", true);
    expect(calls.some((call) => call.url.startsWith("/api/players/"))).toBe(false);
  });

  it("refuses a negative starting balance", async () => {
    stubGameWithBalance();
    render(<SetupPage />);

    fireEvent.change(await screen.findByLabelText("Starting balance"), { target: { value: "-5" } });
    expect(screen.getByText("A starting balance cannot be negative.")).toBeDefined();
  });

  it("cannot be edited once the game has started", async () => {
    stubFetch(() =>
      jsonResponse({
        data: {
          game: game({ status: "active" }),
          players: [player("Alice", "top hat")],
          holdings: [],
          transactions: [],
        },
      }),
    );
    render(<SetupPage />);

    expect((await screen.findByLabelText("Starting balance")) as HTMLInputElement).toHaveProperty(
      "disabled",
      true,
    );
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
  });
});
