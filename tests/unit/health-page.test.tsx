import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import HealthPage from "@/app/(app)/health/page";
import { APP_NAME } from "@/lib/app-config";

describe("the health page", () => {
  it("renders the app's name, read from APP_NAME", () => {
    render(<HealthPage />);

    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(APP_NAME);
  });
});
