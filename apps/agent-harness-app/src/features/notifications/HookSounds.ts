import { HookSound } from "@agent-harness/protocol/NotificationKinds";

let audio: AudioContext | undefined;

/** Call from a user gesture so browsers also allow later notifications to play. */
export async function unlockHookSounds(): Promise<void> {
  audio ??= new AudioContext();
  if (audio.state === "suspended") await audio.resume();
}

export function playHookSound(sound: HookSound): void {
  if (sound === HookSound.Off || audio?.state !== "running") return;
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
