import { withTimeout } from "@agent-harness/core/Async";
import { hasDefaultSound, HookSound, NotificationKind, type DefaultSoundNotice, type SessionHookNotice } from "@agent-harness/protocol/NotificationKinds";

import { native } from "../../native/Native";

let audio: AudioContext | undefined;

const questionAndApproval = new URL("../../assets/hook-sounds/subagent-finished.mp3", import.meta.url);
const bundledSounds: Record<DefaultSoundNotice, URL> = {
  [NotificationKind.QuestionWaiting]: questionAndApproval,
  [NotificationKind.ApprovalNeeded]: questionAndApproval,
  [NotificationKind.TurnFinished]: new URL("../../assets/hook-sounds/turn-finished.mp3", import.meta.url),
  [NotificationKind.TurnFailed]: new URL("../../assets/hook-sounds/turn-failed.mp3", import.meta.url),
  [NotificationKind.SubagentFinished]: new URL("../../assets/hook-sounds/question-and-approval.mp3", import.meta.url),
};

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
  if ((sound === HookSound.Default || sound === HookSound.Custom) && hasDefaultSound(kind)) {
    const context = audio;
    const response = await fetch(bundledSounds[kind]);
    if (!response.ok) throw new Error("The default sound could not be loaded.");
    const source = context.createBufferSource();
    source.buffer = await context.decodeAudioData(await response.arrayBuffer());
    source.connect(context.destination);
    source.onended = () => source.disconnect();
    source.start();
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
