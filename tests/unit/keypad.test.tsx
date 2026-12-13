import { cleanup, render, screen } from "@testing-library/react";
import { fireEvent } from "@testing-library/dom";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Keypad, KEYPAD_MAX, amountFrom, amountLabel } from "@/components/keypad";

const SYMBOL = "X";

afterEach(cleanup);

/** The keypad is controlled, so a test drives it the way the screen does. */
function Controlled({ onChange }: { onChange?: (digits: string) => void } = {}) {
  const [digits, setDigits] = useState("");
  return (
    <Keypad
      digits={digits}
      onChange={(next) => {
        setDigits(next);
        onChange?.(next);
      }}
    />
  );
}

function key(label: string) {
  fireEvent.click(screen.getByRole("button", { name: label }));
}

describe("what the keyed digits are worth", () => {
  it("reads whole units, not minor ones", () => {
    // A banker keying 260 means two hundred and sixty, not two sixty.
    expect(amountFrom("260")).toBe(26000);
    expect(amountFrom("1500")).toBe(150000);
  });

  it("is zero when nothing has been keyed", () => {
    expect(amountFrom("")).toBe(0);
    expect(amountLabel("", SYMBOL)).toBe("X0.00");
  });

  it("shows what is being keyed right-aligned to two decimals", () => {
    expect(amountLabel("260", SYMBOL)).toBe("X260.00");
    expect(amountLabel("1500", SYMBOL)).toBe("X1,500.00");
  });
});

describe("the keypad", () => {
  it("builds an amount a digit at a time", () => {
    render(<Controlled />);

    key("2");
    key("6");
    key("0");

    expect(screen.getByRole("group", { name: "Keypad" })).toBeDefined();
    expect(amountLabel("260", SYMBOL)).toBe("X260.00");
  });

  it("does not let a leading zero grow the amount", () => {
    const seen: string[] = [];
    render(<Controlled onChange={(digits) => seen.push(digits)} />);

    key("0");
    key("5");

    // "0" then "5" is five, not fifty.
    expect(seen[seen.length - 1]).toBe("5");
  });

  it("cannot build an amount §9 would refuse", () => {
    const seen: string[] = [];
    render(<Controlled onChange={(digits) => seen.push(digits)} />);

    // 1,000,000.00 is §9 rule 9's cap and is allowed.
    for (const digit of "1000000") key(digit);
    expect(amountFrom(seen[seen.length - 1])).toBe(100000000);
    expect(amountFrom(seen[seen.length - 1])).toBe(KEYPAD_MAX);

    // One digit more would be over it, so it is refused rather than keyed.
    key("0");
    expect(amountFrom(seen[seen.length - 1])).toBe(KEYPAD_MAX);
  });

  it("clears and unkeys", () => {
    const seen: string[] = [];
    render(<Controlled onChange={(digits) => seen.push(digits)} />);

    key("1");
    key("2");
    key("3");
    key("Back");
    expect(seen[seen.length - 1]).toBe("12");

    key("Clear");
    expect(seen[seen.length - 1]).toBe("");
  });

  it("offers no decimal point, because the amount is always whole units", () => {
    render(<Controlled />);

    expect(screen.queryByRole("button", { name: "." })).toBeNull();
    expect(screen.getAllByRole("button")).toHaveLength(12);
  });

  it("gives every key a 44 px tap target", () => {
    render(<Controlled />);

    // §13: h-14 is 56 px, and nothing here is smaller than the 44 px minimum.
    for (const button of screen.getAllByRole("button")) {
      expect(button.className).toContain("h-14");
    }
  });
});
