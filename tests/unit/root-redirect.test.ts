import { describe, expect, it } from "vitest";
import HomePage from "@/app/(app)/page";

/**
 * §2 step 2: the banker signs in and lands on **Games**.
 *
 * The root is what decides that, because the middleware returns a signing-in
 * banker to the path they asked for and a fresh sign-in asks for `/`.
 *
 * `redirect()` signals by throwing, so the destination is in the error's
 * `digest` — the only place Next.js puts it before a request context exists.
 */
function destinationOf(render: () => unknown): string {
  try {
    render();
  } catch (thrown) {
    const digest = (thrown as { digest?: string }).digest ?? "";
    expect(digest).toContain("NEXT_REDIRECT");
    return digest;
  }

  throw new Error("the root did not redirect at all");
}

describe("the signed-in root", () => {
  it("sends the banker to the games list", () => {
    expect(destinationOf(HomePage)).toContain("/games");
  });

  it("does not send them to the health page, which is a deploy check", () => {
    // P3T-T06: this was `/health`, a Phase 0 leftover. The page stays reachable;
    // it is just no longer where signing in leaves anyone.
    expect(destinationOf(HomePage)).not.toContain("/health");
  });

  it("is a redirect rather than a screen of its own", () => {
    // A second games list here would be a second place for the same screen to
    // drift, so the root renders nothing and points at the one that exists.
    expect(() => HomePage()).toThrow();
  });
});
