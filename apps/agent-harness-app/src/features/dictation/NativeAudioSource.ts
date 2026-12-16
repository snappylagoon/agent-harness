// The native capture path: the Tauri shell captures the microphone (cpal) and streams 100 ms PCM16 frames over a channel. The Rust side is a
// parallel piece (apps/agent-harness-app/src-tauri); the contract here is the one both sides keep:
//   commands  dictation_native_available() -> bool, dictation_capture_start({ deviceId, onFrame: Channel }), dictation_capture_stop()
//   channel   { kind: "frame", pcm_b64 } (1600 samples, 16 kHz mono PCM16 little endian, base64) | { kind: "level", level } | { kind: "error", error_kind, message }
import { ignoreUnknown } from "@agent-harness/protocol/Never";

import { AudioSourceErrorKind, AudioSourceKind, type AudioSource, type AudioSourceError, type Unsubscribe } from "./AudioSource";
import { AudioSourceFailure, toSourceError } from "./SourceFailure";

export const NativeDictationCommand = {
  Available: "dictation_native_available",
  Start: "dictation_capture_start",
  Stop: "dictation_capture_stop",
} as const;

export const NativeMessageKind = { Frame: "frame", Level: "level", Error: "error" } as const;

export type NativeCaptureMessage =
  | { kind: typeof NativeMessageKind.Frame; pcm_b64: string }
  | { kind: typeof NativeMessageKind.Level; level: number }
  | { kind: typeof NativeMessageKind.Error; error_kind: string; message: string };

export type Invoke = (command: string, args?: Record<string, unknown>) => Promise<unknown>;
/** A Tauri `Channel`: the shell calls `onmessage` for every message. */
export interface ChannelLike {
  onmessage: (message: NativeCaptureMessage) => void;
}
export type MakeChannel = () => ChannelLike;

const ERROR_KINDS: readonly string[] = Object.values(AudioSourceErrorKind);

/** Whether the shell can capture (false in a plain page, where the invoke fails, and on a shell build without the command). */
export async function nativeCaptureAvailable(invoke: Invoke): Promise<boolean> {
  try {
    return (await invoke(NativeDictationCommand.Available)) === true;
  } catch {
    return false;
  }
}

/** Base64 of 16 bit little endian samples into the samples. */
export function pcm16FromBase64(base64: string): Int16Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  const view = new DataView(bytes.buffer);
  const out = new Int16Array(Math.floor(bytes.length / 2));
  for (let i = 0; i < out.length; i++) out[i] = view.getInt16(i * 2, true);
  return out;
}

function subscribers<T>() {
  const set = new Set<(value: T) => void>();
  return {
    add(cb: (value: T) => void): Unsubscribe {
      set.add(cb);
      return () => void set.delete(cb);
    },
    emit(value: T) {
      for (const cb of [...set]) cb(value);
    },
  };
}

export function createNativeAudioSource(invoke: Invoke, makeChannel: MakeChannel): AudioSource {
  const frames = subscribers<Int16Array>();
  const levels = subscribers<number>();
  const errors = subscribers<AudioSourceError>();
  let channel: ChannelLike | null = null;

  const receive = (message: NativeCaptureMessage): void => {
    switch (message.kind) {
      case NativeMessageKind.Frame:
        frames.emit(pcm16FromBase64(message.pcm_b64));
        return;
      case NativeMessageKind.Level:
        levels.emit(message.level);
        return;
      case NativeMessageKind.Error: {
        const kind = ERROR_KINDS.includes(message.error_kind) ? (message.error_kind as AudioSourceErrorKind) : AudioSourceErrorKind.Failed;
        errors.emit({ kind, message: message.message });
        return;
      }
      default:
        ignoreUnknown(message);
        return;
    }
  };

  return {
    kind: AudioSourceKind.Native,
    async start({ deviceId }) {
      if (channel !== null) throw new AudioSourceFailure(AudioSourceErrorKind.Failed, "already capturing");
      const next = makeChannel();
      next.onmessage = receive;
      channel = next;
      try {
        await invoke(NativeDictationCommand.Start, { deviceId: deviceId ?? null, onFrame: next });
      } catch (caught) {
        channel = null;
        next.onmessage = () => undefined;
        const mapped = toSourceError(caught);
        // The shell rejects with a string or `{ error_kind, message }`; a plain string is a failure.
        const shell = caught as { error_kind?: unknown } | null;
        const kind = typeof shell?.error_kind === "string" && ERROR_KINDS.includes(shell.error_kind) ? (shell.error_kind as AudioSourceErrorKind) : mapped.kind;
        throw new AudioSourceFailure(kind, mapped.message);
      }
    },
    async stop() {
      const current = channel;
      if (current === null) return;
      channel = null;
      try {
        await invoke(NativeDictationCommand.Stop);
      } finally {
        current.onmessage = () => undefined;
      }
    },
    onFrame: frames.add,
    onLevel: levels.add,
    onError: errors.add,
  };
}
