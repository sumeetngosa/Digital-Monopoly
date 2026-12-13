import { describe, expect, it, vi } from "vitest";

// The guard's predicate is what is under test, not Clerk's middleware.
vi.mock("@clerk/nextjs/server", () => ({ clerkMiddleware: () => () => undefined }));

import { isSignInRoute } from "@/middleware";

describe("the route guard", () => {
  it("lets the sign-in screen through, and the routes Clerk serves under it", () => {
    expect(isSignInRoute("/sign-in")).toBe(true);
    expect(isSignInRoute("/sign-in/factor-one")).toBe(true);
  });

  it("sends every other route to sign-in", () => {
    for (const pathname of [
      "/",
      "/health",
      "/games",
      "/games/new",
      "/api/games",
      "/sign-in-again",
    ]) {
      expect(isSignInRoute(pathname)).toBe(false);
    }
  });
});
