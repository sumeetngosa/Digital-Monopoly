import { cleanup, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach } from "vitest";
import { describe, expect, it, vi } from "vitest";
import { APP_NAME } from "@/lib/app-config";

// Clerk's own component is not what this test is about; it needs a provider and
// a session to render. The route's job is to mount it on the sign-in screen —
// and to leave the palette to the provider, so the props it is given matter.
const signInProps: Record<string, unknown>[] = [];

vi.mock("@clerk/nextjs", () => ({
  ClerkProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  SignIn: (props: Record<string, unknown>) => {
    signInProps.push(props);
    return <div data-testid="clerk-sign-in" />;
  },
}));

// The layout downloads two faces at build time. A unit test cannot, and it is
// not what this file is about.
vi.mock("next/font/google", () => ({
  Inter: () => ({ variable: "--font-inter", className: "" }),
  IBM_Plex_Mono: () => ({ variable: "--font-plex-mono", className: "" }),
}));

import SignInPage from "@/app/(auth)/sign-in/[[...sign-in]]/page";
import RootLayout from "@/app/layout";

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

    // This is a structural test, and it is the reason the screen still has to be
    // looked at: it passes whether or not the card Clerk draws *inside* this
    // panel is flattened, because both rectangles were always DOM — one from the
    // page, one from a stylesheet. The tests below cover the other half.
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

/**
 * The appearance is the half of this screen no DOM assertion can see. These
 * check the instructions the app hands Clerk, which is what decides whether the
 * card Clerk draws is a second surface and whether every word on it is readable.
 *
 * They are not a substitute for looking at the screen, and they are not the
 * guard against a name Clerk does not have: that is the compile-time check in
 * `app/layout.tsx` — `satisfies` for `variables` and `options`, and the element
 * names inferred off Clerk's own `Elements` union for `elements`.
 */
describe("what the app tells Clerk to draw", () => {
  // The layout is called rather than rendered: it returns `<html>`, which cannot
  // be mounted into a test container, and its props are the whole subject here.
  function appearance() {
    const layout = RootLayout({ children: null });
    return layout.props.appearance as {
      cssLayerName?: string;
      options?: { elevation?: string };
      variables?: Record<string, string>;
      elements?: Record<string, string>;
    };
  }

  it("puts Clerk's stylesheet in a layer, without which its classes do nothing", () => {
    // Clerk injects unlayered styles by default, and an unlayered rule beats
    // every rule in `@layer utilities` — so `elements` was a list of classes
    // that never applied. app/globals.css declares where this layer sits.
    expect(appearance().cssLayerName).toBe("clerk");
  });

  it("declares that layer before Tailwind's utilities, which is the other half", () => {
    // The two halves are silent in both directions. `cssLayerName` alone puts
    // Clerk's rules in a layer but does not say where it sits; the statement
    // alone does nothing if Clerk is not told to use the name. Tidy either one
    // away and the screen goes back to two rectangles and invisible text with
    // nothing failing — which is what this test is for. The page itself is
    // checked by looking at it; this only stops the wiring being undone.
    const css = readFileSync(join("app", "globals.css"), "utf8");
    const statement = css.match(/@layer\s+([^;{}]+);/)?.[1];
    expect(statement, "globals.css declares no layer order").toBeDefined();

    const order = (statement ?? "").split(",").map((name) => name.trim());
    // The name has to be the one the provider asks for, not just any name.
    expect(order).toContain(appearance().cssLayerName);
    expect(order.indexOf("clerk")).toBeLessThan(order.indexOf("utilities"));
    // A `@layer` statement may precede `@import`; a rule may not. If this ever
    // moves below the import the browser drops the whole statement.
    expect(css.indexOf("@layer theme")).toBeLessThan(css.indexOf('@import "tailwindcss"'));
  });

  it("flattens Clerk's card, so the panel is the only surface", () => {
    // Clerk's own switch for drawing inside somebody else's container. Being an
    // option and not a class, it cannot be overridden back by a stylesheet.
    expect(appearance().options?.elevation).toBe("flush");
  });

  it("gives Clerk's card the column's width, not the 25rem it draws at", () => {
    expect(appearance().elements?.cardBox).toContain("w-full");
    expect(appearance().elements?.rootBox).toContain("w-full");
  });

  it("uses Clerk v7's variable names, not the ones it renamed away", () => {
    const variables = appearance().variables ?? {};

    // `colorText`, `colorTextSecondary`, `colorInputBackground` and
    // `colorInputText` are Clerk v5's spellings. v7 does not know them and
    // ignores them in silence, which is how four dead variables shipped looking
    // finished — the text and the input stayed Clerk's light defaults.
    for (const renamed of [
      "colorText",
      "colorTextSecondary",
      "colorInputBackground",
      "colorInputText",
    ]) {
      expect(variables).not.toHaveProperty(renamed);
    }

    expect(variables.colorForeground).toBe("var(--text)");
    expect(variables.colorMutedForeground).toBe("var(--text-dim)");
    expect(variables.colorInput).toBe("var(--unit-body)");
    expect(variables.colorInputForeground).toBe("var(--text)");
  });
});
