/**
 * The unit's voice (§6.10).
 *
 * The four sounds are synthesised with the Web Audio API — §6.10 forbids audio
 * files — and they are the physical unit's: a rising tone when money comes in,
 * a flat confirm on a payment, a longer "Kerr-Ching" on a collect, and a buzz
 * when something is refused.
 *
 * Two properties this module keeps, and they are easy to lose:
 *
 * - It reads the mute itself, so no caller ever branches on the setting.
 * - It stays silent until the user's first tap. The audio context is opened by
 *   the first real gesture and not before, so there is no path by which a
 *   browser is asked to make a noise before the banker has touched anything.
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

// ---------------------------------------------------------------------------
// The four sounds (§6.10)
//
// Written as data rather than as four functions: each sound is a list of tones
// with when they start, how long they ring and how high they are. Adding a
// fifth, or changing what a pay-in sounds like, is an edit to the table.
// ---------------------------------------------------------------------------

/** One tone: when it starts, how long it rings, how high it is, and its shape. */
type Tone = {
  readonly at: number;
  readonly duration: number;
  readonly frequency: number;
  readonly type: OscillatorType;
};

const SOUNDS: Record<SoundName, readonly Tone[]> = {
  // Money coming in: two notes, the second higher — the unit rising.
  "pay-in": [
    { at: 0, duration: 0.09, frequency: 660, type: "triangle" },
    { at: 0.09, duration: 0.13, frequency: 990, type: "triangle" },
  ],
  // A payment: one flat note. Nothing is rising or falling, because nothing is.
  payment: [{ at: 0, duration: 0.16, frequency: 440, type: "square" }],
  // A collect: longer, and two chimes, which is what a till sounds like.
  collect: [
    { at: 0, duration: 0.16, frequency: 880, type: "triangle" },
    { at: 0.14, duration: 0.36, frequency: 1320, type: "triangle" },
  ],
  // A refusal: low, flat and harsh. The only sound here that is not pleasant,
  // which is the point — and it is never the only thing that says no.
  error: [{ at: 0, duration: 0.28, frequency: 150, type: "sawtooth" }],
};

/** The unit's voice, once it has been opened. Null until the first gesture. */
let context: AudioContext | null = null;
let listeningForFirstGesture = false;

/**
 * Opens the audio context on the first real gesture.
 *
 * Browsers refuse to start audio before the user has interacted with the page,
 * and §6.10 says the same thing in words. Rather than create a suspended
 * context at import time and hope to resume it, the context is not created
 * until a gesture has happened — so "no sound before the first tap" is a
 * property of the module rather than a promise in a comment.
 *
 * Called from the sound toggle, which is on every signed-in screen. Idempotent.
 */
export function installSoundUnlock(): void {
  if (typeof window === "undefined" || listeningForFirstGesture) return;
  listeningForFirstGesture = true;

  const open = () => {
    window.removeEventListener("pointerdown", open);
    window.removeEventListener("keydown", open);
    openContext();
  };

  window.addEventListener("pointerdown", open, { once: true });
  window.addEventListener("keydown", open, { once: true });
}

function openContext(): AudioContext | null {
  if (context !== null) return context;

  try {
    if (typeof window.AudioContext === "undefined") return null;
    context = new window.AudioContext();
    return context;
  } catch {
    // A browser that will not give us audio is not a reason for a payment to
    // fail, so this is swallowed and the unit is simply silent.
    return null;
  }
}

/**
 * Plays one of §6.10's four sounds.
 *
 * Silent when the unit is muted, and silent before the first tap because there
 * is no context to play into. It is called for its effect on the unit and never
 * for its return value, so a caller cannot come to depend on either.
 */
export function playSound(name: SoundName): void {
  if (!isSoundEnabled()) return;

  const audio = context;
  if (audio === null) return;

  try {
    if (audio.state === "suspended") void audio.resume();

    const now = audio.currentTime;

    for (const tone of SOUNDS[name]) {
      const oscillator = audio.createOscillator();
      const gain = audio.createGain();

      oscillator.type = tone.type;
      oscillator.frequency.value = tone.frequency;

      // A short attack and a decay to near silence, so a tone starts and stops
      // without the click a bare square edge would make.
      const start = now + tone.at;
      const end = start + tone.duration;
      gain.gain.setValueAtTime(0, start);
      gain.gain.linearRampToValueAtTime(0.18, start + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, end);

      oscillator.connect(gain);
      gain.connect(audio.destination);
      oscillator.start(start);
      oscillator.stop(end + 0.02);
    }
  } catch {
    // See above: a sound that will not play is never why a payment fails.
  }
}
