/**
 * The unit's voice (§6.10).
 *
 * Phase 1 ships the switch, not the sound. The four names below are the four
 * sounds the physical unit makes, and `playSound` is a deliberate no-op that
 * Phase 3 fills in with the Web Audio API. Two properties this module must keep
 * when that happens, written down here because they are easy to lose:
 *
 * - It reads the mute itself, so no caller ever branches on the setting.
 * - It stays silent until the user's first tap, which is what browsers require
 *   of an AudioContext.
 *
 * Nothing here throws. A screen that plays a sound is never the reason a
 * payment fails.
 *
 * The setting lives here rather than in the toggle because two things need it:
 * the toggle that shows it, and the sounds that obey it. `subscribeToSound` is
 * the shape `useSyncExternalStore` expects, which is how the toggle reads an
 * external store — `localStorage` — without a hydration mismatch.
 */

/** The four sounds of §6.10, named for the moment that makes them. */
export const SOUND_NAMES = ["pay-in", "payment", "collect", "error"] as const;

export type SoundName = (typeof SOUND_NAMES)[number];

/** Where the mute is remembered (§6.10: "remembered in localStorage"). */
export const SOUND_STORAGE_KEY = "banking-unit.sound";

const STORED_OFF = "off";

/** The current setting, and everyone watching it. */
let enabled = true;
let restored = false;
const listeners = new Set<() => void>();

/**
 * Sound is on by default (§13), so only an explicit "off" turns it off.
 * Anything else — an empty store, a value from a future version, a browser
 * that refuses storage altogether — leaves the unit beeping, because a banker
 * who has never touched the toggle expects to hear it.
 */
export function readSoundPreference(): boolean {
  if (typeof window === "undefined") return true;

  try {
    return window.localStorage.getItem(SOUND_STORAGE_KEY) !== STORED_OFF;
  } catch {
    return true;
  }
}

/**
 * Remembers the mute across reloads. A browser with storage switched off is not
 * the banker's problem: the toggle still works for this session.
 */
export function storeSoundPreference(next: boolean): void {
  if (typeof window === "undefined") return;

  try {
    window.localStorage.setItem(SOUND_STORAGE_KEY, next ? "on" : STORED_OFF);
  } catch {
    // Nothing to do and nothing to report — see above.
  }
}

/** Watches the mute. The subscribe half of the external-store contract. */
export function subscribeToSound(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * The mute as it stands. The stored value is read once, on the first call after
 * the app reaches the browser: the server has no storage, and reading it during
 * the first paint would render a different icon from the one in the HTML.
 */
export function isSoundEnabled(): boolean {
  if (!restored) {
    restored = true;
    enabled = readSoundPreference();
  }
  return enabled;
}

/**
 * What the server renders, and what the first paint on the client shows: §13's
 * default, sound on. The stored mute arrives with the first re-render.
 */
export function isSoundEnabledOnServer(): boolean {
  return true;
}

/** Mutes or unmutes, and remembers it. */
export function setSoundEnabled(next: boolean): void {
  if (restored && enabled === next) return;

  restored = true;
  enabled = next;
  storeSoundPreference(next);

  for (const listener of listeners) listener();
}

/**
 * Plays one of §6.10's four sounds: a short rising tone on a pay-in, a flat
 * confirm on a payment, a longer "Kerr-Ching" on a collect, an error buzz on a
 * refused action.
 *
 * A no-op in Phase 1 — the switch and its memory are the deliverable, and the
 * synthesis arrives with the transactions that make the noises. It is called
 * for its effect on the unit, never for its return value, so the call sites
 * Phase 3 inherits are already correct.
 */
export function playSound(name: SoundName): void {
  // Phase 3 synthesises `name` here, after consulting isSoundEnabled().
  void name;
}
