import { cleanup, render, screen } from "@testing-library/react";
import { afterEach } from "vitest";
import { describe, expect, it, vi } from "vitest";
import { APP_NAME } from "@/lib/app-config";

// Clerk's own component is not what this test is about; it needs a provider and
// a session to render. The route's job is to mount it on the sign-in screen —
// and to leave the palette to the provider, so the props it is given matter.
const signInProps: Record<string, unknown>[] = [];

vi.mock("@clerk/nextjs", () => ({
  SignIn: (props: Record<string, unknown>) => {
    signInProps.push(props);
    return <div data-testid="clerk-sign-in" />;
  },
}));

import SignInPage from "@/app/(auth)/sign-in/[[...sign-in]]/page";

afterEach(() => {
  // This file renders more than once and the project runs Vitest without
  // globals, so Testing Library's automatic cleanup never fires.
  cleanup();
  signInProps.length = 0;
});

describe("the sign-in route", () => {
  it("shows the app's name and mounts Clerk's sign-in", () => {
    render(<SignInPage />);

    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(APP_NAME);
    expect(screen.getByTestId("clerk-sign-in")).toBeDefined();
  });
});

describe("the sign-in screen's one card", () => {
  it("renders the unit's panel and nothing else that looks like a card", () => {
    const { container } = render(<SignInPage />);

    // Clerk's own card is flattened by the appearance on the provider, so this
    // panel is the only surface on the screen. Two offset rectangles was what
    // the product owner photographed.
    expect(container.querySelectorAll('[data-slot="panel"]')).toHaveLength(1);
  });

  it("puts the name and the panel in the same column, so they line up", () => {
    const { container } = render(<SignInPage />);

    const heading = screen.getByRole("heading", { level: 1 });
    const panel = container.querySelector('[data-slot="panel"]');
    expect(heading.parentElement).toBe(panel?.parentElement);
  });

  it("leaves Clerk's colours to the provider rather than setting them here", () => {
    render(<SignInPage />);

    // The palette lives in one place — the provider in app/layout.tsx — so the
    // banker's button in the header gets it too. A second appearance here would
    // be a second definition.
    expect(signInProps[0]?.appearance).toBeUndefined();
  });
});
