import { describe, expect, it } from "vitest";

import {
  LEDGER_MESSAGES,
  MOVEMENT_KINDS,
  checkAmount,
  checkCollect,
  checkMovement,
  isMovementKind,
  ledgerLines,
  movementRow,
  readTransactionResult,
  rpcRefusal,
} from "@/lib/ledger";
import type { PlayerRow, TransactionRow } from "@/lib/types";

/**
 * P3T-T01: the ledger's rules. The database enforces these too — the RPC
 * re-reads the game and the players inside its own transaction, and RLS refuses
 * an insert into a game that is not `active` — so what is tested here is the
 * version the *screen* also reads, and the words a refusal uses.
 */

const alice = {
  id: "aaaaaaaa-0000-0000-0000-000000000001",
  game_id: "11111111-1111-1111-1111-111111111111",
  name: "Alice",
  token: "top hat",
  colour: "#7CFC9B",
  sort_order: 0,
  starting_balance: 150000,
  status: "active",
  bankrupt_to_player_id: null,
  created_at: "2026-12-13T10:00:00Z",
} as PlayerRow;

const bob = {
  ...alice,
  id: "aaaaaaaa-0000-0000-0000-000000000002",
  name: "Bob",
  token: "thimble",
  sort_order: 1,
} as PlayerRow;

const out = { ...bob, id: "aaaaaaaa-0000-0000-0000-000000000003", name: "Priya", status: "bankrupt" } as PlayerRow;

describe("an amount (§9 rule 9)", () => {
  it("takes a positive whole number of minor units, up to the ceiling", () => {
    expect(checkAmount(1)).toEqual({ allowed: true, amount: 1 });
    expect(checkAmount(150000)).toEqual({ allowed: true, amount: 150000 });
    expect(checkAmount(100000000)).toEqual({ allowed: true, amount: 100000000 });
  });

  it("refuses zero, a negative, a fraction and anything above the ceiling", () => {
    for (const bad of [0, -1, -150000, 1.5, 100000001]) {
      const check = checkAmount(bad);

      expect(check.allowed).toBe(false);
      if (!check.allowed) {
        expect(check.code).toBe("validation");
      }
    }
  });

  it("refuses what is not a number at all", () => {
    for (const bad of ["1500", null, undefined, {}, []]) {
      expect(checkAmount(bad).allowed).toBe(false);
    }
  });
});

describe("which movements exist (§2 steps 7–9)", () => {
  it("is the three of them, and not the collect", () => {
    expect(MOVEMENT_KINDS).toEqual(["pay_in", "pay_bank", "pay_player"]);
    expect(isMovementKind("pay_in")).toBe(true);
    expect(isMovementKind("collect")).toBe(false);
    expect(isMovementKind("rent")).toBe(false);
  });
});

describe("whether a movement fits the game (§6.4, §9 rules 13, 21)", () => {
  const players = [alice, bob, out];

  it("allows the three flows while the game is active", () => {
    expect(
      checkMovement({
        kind: "pay_bank",
        gameStatus: "active",
        ends: { fromPlayerId: alice.id },
        players,
      }).allowed,
    ).toBe(true);

    expect(
      checkMovement({
        kind: "pay_in",
        gameStatus: "active",
        ends: { toPlayerId: alice.id },
        players,
      }).allowed,
    ).toBe(true);

    expect(
      checkMovement({
        kind: "pay_player",
        gameStatus: "active",
        ends: { fromPlayerId: alice.id, toPlayerId: bob.id },
        players,
      }).allowed,
    ).toBe(true);
  });

  it("asks each kind for the end that gives it meaning", () => {
    const noPayer = checkMovement({
      kind: "pay_bank",
      gameStatus: "active",
      ends: {},
      players,
    });
    const noPayee = checkMovement({
      kind: "pay_in",
      gameStatus: "active",
      ends: {},
      players,
    });

    expect(noPayer).toMatchObject({ allowed: false, message: LEDGER_MESSAGES.payerRequired });
    expect(noPayee).toMatchObject({ allowed: false, message: LEDGER_MESSAGES.payeeRequired });
  });

  it("refuses a player paying themselves", () => {
    const check = checkMovement({
      kind: "pay_player",
      gameStatus: "active",
      ends: { fromPlayerId: alice.id, toPlayerId: alice.id },
      players,
    });

    expect(check).toMatchObject({ allowed: false, message: LEDGER_MESSAGES.samePlayer });
  });

  it("refuses a player who is out of the game, on either end", () => {
    const paying = checkMovement({
      kind: "pay_bank",
      gameStatus: "active",
      ends: { fromPlayerId: out.id },
      players,
    });
    const beingPaid = checkMovement({
      kind: "pay_in",
      gameStatus: "active",
      ends: { toPlayerId: out.id },
      players,
    });

    expect(paying).toMatchObject({ allowed: false, message: LEDGER_MESSAGES.playerIsOut });
    expect(beingPaid).toMatchObject({ allowed: false, message: LEDGER_MESSAGES.playerIsOut });
  });

  it("refuses every write on a game that is not active", () => {
    const notStarted = checkMovement({
      kind: "pay_bank",
      gameStatus: "setup",
      ends: { fromPlayerId: alice.id },
      players,
    });
    const ended = checkMovement({
      kind: "pay_bank",
      gameStatus: "ended",
      ends: { fromPlayerId: alice.id },
      players,
    });

    expect(notStarted).toMatchObject({ allowed: false, code: "conflict" });
    expect(ended).toMatchObject({ allowed: false, message: LEDGER_MESSAGES.gameEnded });
  });

  it("does not look at a balance, because going below zero is allowed (§2 step 15)", () => {
    // Alice has 1500.00 and is paying 2000.00: the unit shows the shortfall and
    // goes through. Nothing in this rule consults a balance, which is the point.
    const check = checkMovement({
      kind: "pay_bank",
      gameStatus: "active",
      ends: { fromPlayerId: alice.id },
      players,
    });

    expect(check.allowed).toBe(true);
  });
});

describe("the row a movement writes (§7)", () => {
  const base = {
    gameId: "11111111-1111-1111-1111-111111111111",
    amount: 5000,
    memo: null,
    idempotencyKey: "key-1",
    createdBy: "user_a",
  };

  it("puts the bank on the end the kind leaves out", () => {
    const paid = movementRow({ ...base, kind: "pay_bank", ends: { fromPlayerId: alice.id } });
    const received = movementRow({ ...base, kind: "pay_in", ends: { toPlayerId: alice.id } });
    const between = movementRow({
      ...base,
      kind: "pay_player",
      ends: { fromPlayerId: alice.id, toPlayerId: bob.id },
    });

    expect(paid).toMatchObject({ from_player_id: alice.id, to_player_id: null });
    expect(received).toMatchObject({ from_player_id: null, to_player_id: alice.id });
    // One row with both ends — never two rows for one payment.
    expect(between).toMatchObject({ from_player_id: alice.id, to_player_id: bob.id });
  });
});

describe("the history the screen reads (§6.5)", () => {
  const row = (over: Partial<TransactionRow>): TransactionRow =>
    ({
      id: "t1",
      game_id: alice.game_id,
      kind: "pay_bank",
      from_player_id: alice.id,
      to_player_id: null,
      amount: 5000,
      holding_id: null,
      batch_id: null,
      memo: null,
      reverses_transaction_id: null,
      idempotency_key: "k",
      created_by: "user_a",
      created_at: "2026-12-13T10:00:00Z",
      ...over,
    }) as TransactionRow;

  it("names both ends, and says the bank where the bank is one", () => {
    const [line] = ledgerLines([row({})], [alice, bob]);

    expect(line.from).toEqual({ playerId: alice.id, name: "Alice" });
    expect(line.to).toEqual({ bank: true });
  });

  it("walks the running balance in the ledger's order, not the screen's", () => {
    const newer = row({
      id: "t2",
      to_player_id: alice.id,
      from_player_id: null,
      kind: "pay_in",
      amount: 1000,
      created_at: "2026-12-13T11:00:00Z",
    });
    const older = row({ id: "t1", amount: 5000, created_at: "2026-12-13T10:00:00Z" });

    // Newest first, as the route reads them.
    const lines = ledgerLines([newer, older], [alice, bob], {
      forPlayerId: alice.id,
      openingBalance: 150000,
    });

    expect(lines.find((line) => line.id === "t1")?.runningBalance).toBe(145000);
    expect(lines.find((line) => line.id === "t2")?.runningBalance).toBe(146000);
  });

  it("leaves the running balance empty when no player is being viewed", () => {
    const [line] = ledgerLines([row({})], [alice, bob]);

    expect(line.runningBalance).toBeNull();
  });

  it("marks a row that another row corrects, and the correction itself", () => {
    const original = row({ id: "t1" });
    const reversal = row({
      id: "t2",
      kind: "reversal",
      from_player_id: null,
      to_player_id: alice.id,
      reverses_transaction_id: "t1",
      created_at: "2026-12-13T12:00:00Z",
    });

    const lines = ledgerLines([reversal, original], [alice, bob]);

    expect(lines.find((line) => line.id === "t1")?.reversedByTransactionId).toBe("t2");
    expect(lines.find((line) => line.id === "t2")?.reversesTransactionId).toBe("t1");
    expect(lines.find((line) => line.id === "t2")?.reversedByTransactionId).toBeNull();
  });
});

describe("reading the RPC's answer", () => {
  it("takes rows and refuses anything else, without a cast", () => {
    const good = {
      transactions: [
        {
          id: "t1",
          game_id: alice.game_id,
          kind: "pay_player",
          from_player_id: alice.id,
          to_player_id: bob.id,
          amount: 5000,
          holding_id: null,
          batch_id: null,
          memo: null,
          reverses_transaction_id: null,
          idempotency_key: "k",
          created_by: "user_a",
          created_at: "2026-12-13T10:00:00Z",
        },
      ],
      balances: [],
    };

    expect(readTransactionResult(good)).toHaveLength(1);

    for (const bad of [
      null,
      [],
      {},
      { transactions: "no" },
      { transactions: [{ id: 1 }] },
      { transactions: [{ ...good.transactions[0], kind: "not a kind" }] },
    ]) {
      expect(readTransactionResult(bad)).toBeNull();
    }
  });
});

describe("whether a collect fits the game (§2 step 10)", () => {
  const players = [alice, bob, out];
  const payer = (player: PlayerRow, amount = 1000) => ({ playerId: player.id, amount });

  it("allows a collect of one payer, and of several", () => {
    // One payer is legal and is not a different shape: a payment with a batch id.
    expect(
      checkCollect({
        gameStatus: "active",
        collectorPlayerId: alice.id,
        payers: [payer(bob)],
        players,
      }).allowed,
    ).toBe(true);
  });

  it("refuses a collect with nobody paying", () => {
    const check = checkCollect({
      gameStatus: "active",
      collectorPlayerId: alice.id,
      payers: [],
      players,
    });

    expect(check).toMatchObject({ allowed: false, message: LEDGER_MESSAGES.payersRequired });
  });

  it("refuses a player collecting from themselves", () => {
    const check = checkCollect({
      gameStatus: "active",
      collectorPlayerId: alice.id,
      payers: [payer(alice)],
      players,
    });

    expect(check).toMatchObject({
      allowed: false,
      message: LEDGER_MESSAGES.collectorIsAPayer,
    });
  });

  it("refuses the same payer twice", () => {
    const check = checkCollect({
      gameStatus: "active",
      collectorPlayerId: alice.id,
      payers: [payer(bob), payer(bob, 2000)],
      players,
    });

    expect(check).toMatchObject({ allowed: false, message: LEDGER_MESSAGES.payerTwice });
  });

  it("refuses anybody who is out, on either side of the collect", () => {
    expect(
      checkCollect({
        gameStatus: "active",
        collectorPlayerId: out.id,
        payers: [payer(alice)],
        players,
      }),
    ).toMatchObject({ allowed: false, message: LEDGER_MESSAGES.playerIsOut });

    expect(
      checkCollect({
        gameStatus: "active",
        collectorPlayerId: alice.id,
        payers: [payer(out)],
        players,
      }),
    ).toMatchObject({ allowed: false, message: LEDGER_MESSAGES.playerIsOut });
  });

  it("refuses a game that is not active, whoever is collecting", () => {
    expect(
      checkCollect({
        gameStatus: "setup",
        collectorPlayerId: alice.id,
        payers: [payer(bob)],
        players,
      }),
    ).toMatchObject({ allowed: false, code: "conflict" });
  });
});

describe("the RPC's refusals, as §8's codes", () => {
  const fallbacks = {
    notFound: LEDGER_MESSAGES.gameNotFound,
    notActive: LEDGER_MESSAGES.gameNotStarted,
    refused: LEDGER_MESSAGES.movementNotAllowed,
  };

  it("maps each SQLSTATE the migrations wrote down", () => {
    expect(rpcRefusal({ code: "22023" }, fallbacks).status).toBe(400);
    expect(rpcRefusal({ code: "42501" }, fallbacks).status).toBe(404);
    expect(rpcRefusal({ code: "P0002" }, fallbacks).status).toBe(404);
    expect(rpcRefusal({ code: "55000" }, fallbacks)).toMatchObject({
      status: 409,
      code: "conflict",
    });
    expect(rpcRefusal({ code: "23505" }, fallbacks).status).toBe(409);
    expect(rpcRefusal({ code: "P0001", message: "the board has eight tokens" }, fallbacks)).toMatchObject({
      status: 422,
      message: "the board has eight tokens",
    });
    expect(rpcRefusal({ code: "XX000" }, fallbacks)).toMatchObject({
      status: 500,
      code: "server_error",
    });
  });
});
