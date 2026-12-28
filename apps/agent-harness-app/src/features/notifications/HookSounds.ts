import { withTimeout } from "@agent-harness/core/Async";
import { hasDefaultSound, HookSound, NotificationKind, type DefaultSoundNotice, type SessionHookNotice } from "@agent-harness/protocol/NotificationKinds";

import questionAndApproval from "../../assets/hook-sounds/subagent-finished.mp3?url";
import turnFailed from "../../assets/hook-sounds/turn-failed.mp3?url";
import turnFinished from "../../assets/hook-sounds/turn-finished.mp3?url";
import subagentFinished from "../../assets/hook-sounds/question-and-approval.mp3?url";
import { native } from "../../native/Native";

let audio: AudioContext | undefined;

const bundledSounds: Record<DefaultSoundNotice, string> = {
  [NotificationKind.QuestionWaiting]: questionAndApproval,
  [NotificationKind.ApprovalNeeded]: questionAndApproval,
  [NotificationKind.TurnFinished]: turnFinished,
  [NotificationKind.TurnFailed]: turnFailed,
  [NotificationKind.SubagentFinished]: subagentFinished,
};

export async function unlockHookSounds(): Promise<void> {
  if (native.hookAudio() !== undefined) return;
  if (audio?.state === "closed") audio = undefined;
  const context = audio ??= new AudioContext();
  const playbackError = () => new Error("The browser did not enable audio playback.");
  if (context.state !== "running") await withTimeout(3, () => context.resume(), playbackError);
  if (context.state !== "running") throw playbackError();
}

// Coalesce bursts before starting native playback or fetching audio. A request
// for a decision must still be audible while completion sounds are suppressed.
export function notificationPlayer(play: (kind: SessionHookNotice, sound: HookSound) => Promise<void>, now = () => performance.now()) {
  const available = new Map<"request" | "activity", number>();
  return async (kind: SessionHookNotice, sound: HookSound): Promise<void> => {
    if (sound === HookSound.Off) return;
    const lane = kind === NotificationKind.QuestionWaiting || kind === NotificationKind.ApprovalNeeded ||
      kind === NotificationKind.SubagentQuestion ? "request" : "activity";
    const start = now();
    if (start < (available.get(lane) ?? 0)) return;
    available.set(lane, Infinity);
    try {
      await play(kind, sound);
    } finally {
      available.set(lane, start + (lane === "request" ? 1000 : 3000));
    }
  };
}

const notify = notificationPlayer((kind, sound) => play(kind, sound, false));

export function playHookSound(kind: SessionHookNotice, sound: HookSound, preview = false): Promise<void> {
  return preview ? play(kind, sound, true) : notify(kind, sound);
}

async function play(kind: SessionHookNotice, sound: HookSound, preview = false): Promise<void> {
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
