"use client";

import { Volume2, VolumeX } from "lucide-react";
import { useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import {
  isSoundEnabled,
  isSoundEnabledOnServer,
  setSoundEnabled,
  subscribeToSound,
} from "@/lib/sound";

/**
 * The unit's mute (§6.10, §13): on by default, remembered across reloads, and
 * never the only feedback for anything. Every sound has an on-screen
 * equivalent, so a muted unit is a complete app rather than a silent one.
 *
 * The setting is read through `useSyncExternalStore` rather than copied into
 * state on mount: the server has no `localStorage`, so the first paint shows
 * §13's default and the stored mute arrives on the re-render that follows,
 * with no hydration mismatch and no `setState` in an effect.
 *
 * The two states differ in shape as well as in name — a speaker with waves
 * against a struck-through one — so the state does not rest on colour, and
 * `aria-pressed` carries it to a screen reader.
 */
export function SoundToggle() {
  const enabled = useSyncExternalStore(
    subscribeToSound,
    isSoundEnabled,
    isSoundEnabledOnServer,
  );

  const label = enabled ? "Sound on" : "Sound off";

  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      onClick={() => setSoundEnabled(!enabled)}
      aria-pressed={enabled}
      aria-label={`${label}. Turn sound ${enabled ? "off" : "on"}.`}
      title={label}
    >
      {enabled ? <Volume2 aria-hidden="true" /> : <VolumeX aria-hidden="true" />}
    </Button>
  );
}
