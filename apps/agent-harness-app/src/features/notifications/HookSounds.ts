import { withTimeout } from "@agent-harness/core/Async";
import { HookSound, type SessionHookNotice } from "@agent-harness/protocol/NotificationKinds";

import { native } from "../../native/Native";

let audio: AudioContext | undefined;

export async function unlockHookSounds(): Promise<void> {
  if (native.hookAudio() !== undefined) return;
  if (audio?.state === "closed") audio = undefined;
  const context = audio ??= new AudioContext();
  const playbackError = () => new Error("The browser did not enable audio playback.");
  if (context.state !== "running") await withTimeout(3, () => context.resume(), playbackError);
  if (context.state !== "running") throw playbackError();
}

export async function playHookSound(kind: SessionHookNotice, sound: HookSound, preview = false): Promise<void> {
  if (sound === HookSound.Off) return;
  const desktop = native.hookAudio();
  if (desktop !== undefined) return desktop.play(kind, sound, preview);
  if (preview && sound === HookSound.Custom) throw new Error("Open the desktop app to preview the saved audio file.");
  if (preview) await unlockHookSounds();
  if (audio?.state !== "running") {
    if (preview) throw new Error("The browser paused audio playback.");
    return;
  }
  const notes = sound === HookSound.Bell ? [784, 1047] : [523, 659];
  for (const [index, frequency] of notes.entries()) {
    const at = audio.currentTime + 0.1 * index;
    const oscillator = audio.createOscillator();
    const gain = audio.createGain();
    oscillator.frequency.value = frequency;
    gain.gain.setValueAtTime(0.001, at);
    gain.gain.exponentialRampToValueAtTime(0.12, at + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, at + 0.22);
    oscillator.connect(gain).connect(audio.destination);
    oscillator.onended = () => { oscillator.disconnect(); gain.disconnect(); };
    oscillator.start(at);
    oscillator.stop(at + 0.23);
  }
}
