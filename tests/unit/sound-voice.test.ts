import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * §6.10's four sounds, synthesised rather than loaded.
 *
 * jsdom has no Web Audio, so the context is faked: what is checked is what the
 * module asks it to do — which tones, how many, and whether it asks at all
 * before the user has touched anything.
 */

type Started = { type: string; frequency: number; start: number; stop: number };

/** The parts of an oscillator the module touches. */
type FakeOscillator = {
  type: string;
  frequency: { value: number };
  connect: (node: unknown) => void;
  start: (at: number) => void;
  stop: (at: number) => void;
};

const started: Started[] = [];
let contextsCreated = 0;

function fakeAudioContext() {
  contextsCreated += 1;
  return {
    state: "running" as AudioContextState,
    currentTime: 10,
    resume: vi.fn(() => Promise.resolve()),
    destination: {},
    createOscillator: (): FakeOscillator => {
      const tone: FakeOscillator = {
        type: "sine",
        frequency: { value: 0 },
        connect: () => undefined,
        start: () => undefined,
        stop: () => undefined,
      };

      const record: Started = { type: "", frequency: 0, start: 0, stop: 0 };

      tone.start = (at) => {
        record.start = at;
        record.type = tone.type;
        record.frequency = tone.frequency.value;
      };
      tone.stop = (at) => {
        record.stop = at;
        started.push(record);
      };

      return tone;
    },
    createGain: () => ({
      gain: {
        setValueAtTime: () => undefined,
        linearRampToValueAtTime: () => undefined,
        exponentialRampToValueAtTime: () => undefined,
      },
      connect: () => undefined,
    }),
  };
}

/** A fresh copy of the module, so its module-level state starts clean. */
async function freshSound() {
  vi.resetModules();
  return await import("@/lib/sound");
}

beforeEach(() => {
  started.length = 0;
  contextsCreated = 0;
  window.localStorage.clear();
  vi.stubGlobal("AudioContext", vi.fn(fakeAudioContext));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("the unit's voice", () => {
  it("makes no sound before the user has touched anything", async () => {
    const sound = await freshSound();

    // No gesture has happened, so there is no context to play into — §6.10's
    // rule is a property of the module, not a promise in a comment.
    sound.playSound("pay-in");

    expect(contextsCreated).toBe(0);
    expect(started).toHaveLength(0);
  });

  it("opens on the first gesture and stays open", async () => {
    const sound = await freshSound();
    sound.installSoundUnlock();

    window.dispatchEvent(new Event("pointerdown"));
    sound.playSound("payment");

    expect(contextsCreated).toBe(1);
    expect(started.length).toBeGreaterThan(0);
  });

  it("gives each of the four its own sound", async () => {
    const sound = await freshSound();
    sound.installSoundUnlock();
    window.dispatchEvent(new Event("pointerdown"));

    const tonesFor = (name: "pay-in" | "payment" | "collect" | "error") => {
      started.length = 0;
      sound.playSound(name);
      return started.map((tone) => ({ type: tone.type, frequency: tone.frequency }));
    };

    const payIn = tonesFor("pay-in");
    const payment = tonesFor("payment");
    const collect = tonesFor("collect");
    const error = tonesFor("error");

    // A rising tone on a pay-in: two notes, the second higher.
    expect(payIn).toHaveLength(2);
    expect(payIn[1].frequency).toBeGreaterThan(payIn[0].frequency);

    // A flat confirm on a payment: one note.
    expect(payment).toHaveLength(1);

    // A longer "Kerr-Ching" on a collect: two chimes, and the last one rings
    // longest of anything here.
    expect(collect).toHaveLength(2);
    expect(collect[1].frequency).toBeGreaterThan(collect[0].frequency);

    // An error buzz on a refused action: one note, and the lowest.
    expect(error).toHaveLength(1);
    expect(error[0].frequency).toBeLessThan(payment[0].frequency);

    // And no two of the four are the same sound.
    const shapes = [payIn, payment, collect, error].map((tones) => JSON.stringify(tones));
    expect(new Set(shapes).size).toBe(4);
  });

  it("says nothing at all when the unit is muted", async () => {
    const sound = await freshSound();
    sound.installSoundUnlock();
    window.dispatchEvent(new Event("pointerdown"));

    sound.setSoundEnabled(false);
    started.length = 0;

    for (const name of sound.SOUND_NAMES) sound.playSound(name);

    expect(started).toHaveLength(0);
  });

  it("keeps the mute across a reload", async () => {
    const first = await freshSound();
    first.setSoundEnabled(false);

    const second = await freshSound();
    expect(second.isSoundEnabled()).toBe(false);
    expect(second.readSoundPreference()).toBe(false);
  });
});
