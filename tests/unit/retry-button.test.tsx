import { cleanup, render, screen } from "@testing-library/react";
import { fireEvent } from "@testing-library/dom";
import { afterEach, describe, expect, it, vi } from "vitest";

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh }),
}));

import { RetryButton } from "@/components/retry-button";

/**
 * P6P-T02: the History screen is a server component, so its failure has no
 * state to bump. "Try again" has to ask the server for the route again, not
 * follow a link Next can answer from its client cache.
 */

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("the server-screen retry", () => {
  it("refreshes the route rather than navigating to a cached copy", () => {
    render(<RetryButton />);

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));

    expect(refresh).toHaveBeenCalledTimes(1);
  });
});
