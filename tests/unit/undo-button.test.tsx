import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { fireEvent } from "@testing-library/dom";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * §2 step 16 and §6.6: Undo on the table.
 *
 * The reverse route is Lane A's P5B-T02 and is not on `main` yet, so the table
 * POST is answered from §8's `TransactionResult` shape by the stub. The body —
 * `{ idempotencyKey }` and nothing else — is pinned here, and the component's
 * own rules (nothing to undo, already a correction, ended) are pinned directly.
 */

const { replace } = vi.hoisted(() => ({ replace: vi.fn() }));

vi.mock("next/navigation", () => ({
  useParams: () => ({ id: "game-1" }),
  useRouter: () => ({ replace }),
}));

import TablePage from "@/app/(app)/games/[id]/page";
import { UndoButton } from "@/components/undo-button";
import type {
  BoardSpaceRow,
  GameDetail,
  GameStatus,
  PlayerCard,
  TransactionRow,
  TxnKind,
} from "@/lib/types";

const CURRENCY = "X";

function person(id: string, name: string): PlayerCard {
  return {
    id,
    game_id: "game-1",
    name,
    token: "top hat",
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

const PLAYERS = [person("p1", "Alice"), person("p2", "Bob"), person("p3", "Carol")];

let count = 0;

function txn(partial: Partial<TransactionRow> = {}): TransactionRow {
  count += 1;

  return {
    id: `txn-${count}`,
    game_id: "game-1",
    kind: "pay_player",
    from_player_id: "p1",
    to_player_id: "p2",
    amount: 5000,
    holding_id: null,
    batch_id: null,
    memo: null,
    reverses_transaction_id: null,
    idempotency_key: `key-${count}`,
    created_by: "banker",
    created_at: `2026-12-13T10:${String(count).padStart(2, "0")}:00.000Z`,
    ...partial,
  };
}

function renderUndo(options: {
  transactions?: TransactionRow[];
  gameStatus?: GameStatus;
  busy?: boolean;
  failure?: string | null;
  onConfirm?: (transactionId: string, key: string) => void;
}) {
  return render(
    <UndoButton
      transactions={options.transactions ?? [txn()]}
      players={PLAYERS}
      gameStatus={options.gameStatus ?? "active"}
      currencySymbol={CURRENCY}
      busy={options.busy ?? false}
      failure={options.failure ?? null}
      status={null}
      onConfirm={options.onConfirm ?? vi.fn()}
    />,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("the Undo control (§2 step 16, §6.6)", () => {
  it("says there is nothing to undo on an empty ledger", () => {
    renderUndo({ transactions: [] });

    expect(screen.getByRole("button", { name: "Undo" })).toHaveProperty(
      "disabled",
      true,
    );
    expect(screen.getByText("There is nothing to undo.")).toBeDefined();
  });

  it("refuses to undo a correction", () => {
    renderUndo({ transactions: [txn({ kind: "reversal" })] });

    expect(screen.getByRole("button", { name: "Undo" })).toHaveProperty(
      "disabled",
      true,
    );
    expect(screen.getByText("The last entry is already a correction.")).toBeDefined();
  });

  it("is disabled once the game has ended", () => {
    renderUndo({ gameStatus: "ended" });

    expect(screen.getByRole("button", { name: "Undo" })).toHaveProperty(
      "disabled",
      true,
    );
    expect(screen.getByText("This game has ended.")).toBeDefined();
  });

  it("names the payment before it reverses it", () => {
    renderUndo({ transactions: [txn({ kind: "pay_player" })] });

    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(screen.getByText("Undo the X50.00 paid from Alice to Bob?")).toBeDefined();
  });

  it("says the bank when one end is the bank", () => {
    renderUndo({
      transactions: [txn({ kind: "pay_in", from_player_id: null, to_player_id: "p3" })],
    });

    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(
      screen.getByText("Undo the X50.00 paid from the bank to Carol?"),
    ).toBeDefined();
  });

  it("names the batch total and says the whole batch reverses", () => {
    renderUndo({
      transactions: [
        txn({ kind: "collect", from_player_id: "p2", to_player_id: "p1", amount: 1000, batch_id: "batch-1" }),
        txn({ kind: "collect", from_player_id: "p3", to_player_id: "p1", amount: 2000, batch_id: "batch-1" }),
      ],
    });

    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(
      screen.getByText("Undo the last collect of X30.00? The whole batch is reversed."),
    ).toBeDefined();
    expect(
      screen.getByText("That was one row of a batch, so the whole batch is reversed."),
    ).toBeDefined();
  });

  it("sends the row and one key, and one press is one call", () => {
    const onConfirm = vi.fn();
    renderUndo({ transactions: [txn({ id: "txn-last" })], onConfirm });

    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    const confirm = screen.getByRole("button", { name: "Undo the entry" });
    fireEvent.click(confirm);
    fireEvent.click(confirm);

    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onConfirm).toHaveBeenCalledWith("txn-last", expect.any(String));
  });

  it("shows the server's refusal readably", () => {
    renderUndo({ failure: "That entry has already been reversed." });

    expect(screen.getByRole("alert")).toHaveProperty(
      "textContent",
      "That entry has already been reversed.",
    );
  });
});

// ---------------------------------------------------------------------------
// The table's write: §8 `POST /api/transactions/[id]/reverse`.
// ---------------------------------------------------------------------------

const SPACES: BoardSpaceRow[] = [
  {
    id: "us:00",
    board_set: "us",
    space_index: 0,
    name: "GO",
    kind: "go",
    group_name: null,
    price: null,
    house_cost: null,
    mortgage_value: null,
    rent_base: null,
    rent_1: null,
    rent_2: null,
    rent_3: null,
    rent_4: null,
    rent_hotel: null,
  },
];

type StubOptions = {
  transactions?: TransactionRow[];
  status?: GameStatus;
  refuseWith?: { code: string; message: string };
};

function detail(status: GameStatus, transactions: TransactionRow[]): GameDetail {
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
    players: PLAYERS,
    holdings: [],
    transactions,
  };
}

function jsonResponse(body: unknown, ok = true, status = 200) {
  return Promise.resolve({ ok, status, json: () => Promise.resolve(body) } as Response);
}

function stubTable(options: StubOptions = {}) {
  const calls: { url: string; body: unknown }[] = [];
  const rows = [...(options.transactions ?? [txn({ id: "txn-last" })])];
  const status = options.status ?? "active";

  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        const body = JSON.parse(String(init.body)) as { idempotencyKey: string };
        calls.push({ url, body });

        if (options.refuseWith !== undefined) {
          return jsonResponse({ error: options.refuseWith }, false, 422);
        }

        // The server writes the opposite row; the screen's re-read sees it.
        rows.unshift(
          txn({
            id: "txn-reversal",
            kind: "reversal" as TxnKind,
            from_player_id: null,
            to_player_id: null,
            reverses_transaction_id: "txn-last",
            created_at: "2026-12-13T11:00:00.000Z",
          }),
        );

        return jsonResponse({
          data: { transactions: [rows[0]], balances: [] },
        });
      }

      if (url.startsWith("/api/boards/")) return jsonResponse({ data: SPACES });

      return jsonResponse({ data: detail(status, rows) });
    }),
  );

  return calls;
}

describe("the table's Undo request (§8)", () => {
  it("posts the row with one fresh key and re-reads", async () => {
    const calls = stubTable();
    render(<TablePage />);

    await screen.findByRole("heading", { name: "Christmas 2026" });
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(screen.getByText("Undo the X50.00 paid from Alice to Bob?")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Undo the entry" }));

    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0].url).toBe("/api/transactions/txn-last/reverse");
    expect(calls[0].body).toEqual({ idempotencyKey: expect.any(String) });

    // The re-read's newest row is the reversal, so Undo now refuses it.
    expect(
      await screen.findByText("The last entry is already a correction."),
    ).toBeDefined();
  });

  it("shows a 422 in the server's own words", async () => {
    const calls = stubTable({
      refuseWith: { code: "rule_refused", message: "That entry has already been reversed." },
    });
    render(<TablePage />);

    await screen.findByRole("heading", { name: "Christmas 2026" });
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    fireEvent.click(screen.getByRole("button", { name: "Undo the entry" }));

    expect(await screen.findByRole("alert")).toHaveProperty(
      "textContent",
      "That entry has already been reversed.",
    );
    expect(calls).toHaveLength(1);
  });
});
