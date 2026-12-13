import { cleanup, render, screen } from "@testing-library/react";
import { fireEvent } from "@testing-library/dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The setting lives in module state, so each test loads a fresh copy of it —
// otherwise "on by default" would only ever be true for the first test.
async function freshSoundModule() {
  vi.resetModules();
  return await import("@/lib/sound");
}

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  // This file renders more than once, and the project runs Vitest without
  // globals, so Testing Library's automatic cleanup never fires.
  cleanup();
  vi.resetModules();
});

describe("the sound preference", () => {
  it("is on by default", async () => {
    const sound = await freshSoundModule();
    expect(sound.readSoundPreference()).toBe(true);
  });

  it("is off only when the store says so", async () => {
    window.localStorage.setItem("banking-unit.sound", "off");
    const sound = await freshSoundModule();
    expect(sound.readSoundPreference()).toBe(false);
  });

  it("stays on when the store holds something it does not understand", async () => {
    window.localStorage.setItem("banking-unit.sound", "banana");
    const sound = await freshSoundModule();
    expect(sound.readSoundPreference()).toBe(true);
  });
});

describe("playSound", () => {
  it("does not throw for any of the four sounds", async () => {
    const sound = await freshSoundModule();
    for (const name of sound.SOUND_NAMES) {
      expect(() => sound.playSound(name)).not.toThrow();
    }
  });

  it("covers the four sounds of §6.10", async () => {
    const sound = await freshSoundModule();
    expect([...sound.SOUND_NAMES]).toEqual(["pay-in", "payment", "collect", "error"]);
  });
});

describe("the sound toggle", () => {
  it("is on by default and shows a mute", async () => {
    const { SoundToggle } = await import("@/components/sound-toggle");
    render(<SoundToggle />);

    const button = screen.getByRole("button");
    expect(button.getAttribute("aria-pressed")).toBe("true");
    expect(button.getAttribute("aria-label")).toContain("Sound on");
  });

  it("mutes when pressed, and remembers it", async () => {
    const { SoundToggle } = await import("@/components/sound-toggle");
    render(<SoundToggle />);

    fireEvent.click(screen.getByRole("button"));

    expect(screen.getByRole("button").getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByRole("button").getAttribute("aria-label")).toContain("Sound off");
    expect(window.localStorage.getItem("banking-unit.sound")).toBe("off");
  });

  it("comes back muted after a reload", async () => {
    window.localStorage.setItem("banking-unit.sound", "off");
    const { SoundToggle } = await import("@/components/sound-toggle");
    render(<SoundToggle />);

    expect(screen.getByRole("button").getAttribute("aria-pressed")).toBe("false");
  });

  it("unmutes again", async () => {
    window.localStorage.setItem("banking-unit.sound", "off");
    const { SoundToggle } = await import("@/components/sound-toggle");
    render(<SoundToggle />);

    fireEvent.click(screen.getByRole("button"));

    expect(screen.getByRole("button").getAttribute("aria-pressed")).toBe("true");
    expect(window.localStorage.getItem("banking-unit.sound")).toBe("on");
  });
});
