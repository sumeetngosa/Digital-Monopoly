import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { APP_NAME } from "@/lib/app-config";

// Clerk's own component is not what this test is about; it needs a provider and
// a session to render. The route's job is to mount it on the sign-in screen.
vi.mock("@clerk/nextjs", () => ({
  SignIn: () => <div data-testid="clerk-sign-in" />,
}));

import SignInPage from "@/app/(auth)/sign-in/[[...sign-in]]/page";

describe("the sign-in route", () => {
  it("shows the app's name and mounts Clerk's sign-in", () => {
    render(<SignInPage />);

    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(APP_NAME);
    expect(screen.getByTestId("clerk-sign-in")).toBeDefined();
  });
});
