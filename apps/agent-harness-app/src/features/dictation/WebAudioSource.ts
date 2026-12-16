// The web capture path: getUserMedia plus an AudioWorklet, turned into 100 ms PCM16 frames at 16 kHz mono. Every browser API comes in through `WebAudioDeps`.
import { createChunker, createResampler, downmixToMono, floatToPcm16, pcm16Level } from "./Audio";
import { CAPTURE_PROCESSOR_NAME, CAPTURE_PROCESSOR_SOURCE } from "./AudioWorklet";
import { AudioSourceErrorKind, AudioSourceKind, type AudioSource, type AudioSourceError, type Unsubscribe } from "./AudioSource";
import { AudioSourceFailure, mapMediaError, toSourceError } from "./SourceFailure";

export interface TrackLike {
  stop(): void;
  addEventListener(type: "ended", listener: () => void): void;
  removeEventListener(type: "ended", listener: () => void): void;
}
export interface StreamLike {
  getTracks(): TrackLike[];
}
export interface GraphNodeLike {
  connect(next: unknown): unknown;
  disconnect(): void;
}
export interface WorkletNodeLike extends GraphNodeLike {
  port: { onmessage: ((event: { data: unknown }) => void) | null };
}
export interface ContextLike {
  sampleRate: number;
  destination: unknown;
  audioWorklet: { addModule(url: string): Promise<void> };
  createMediaStreamSource(stream: StreamLike): GraphNodeLike;
  resume(): Promise<void>;
  close(): Promise<void>;
}

export interface WebAudioDeps {
  getUserMedia(constraints: { audio: { echoCancellation: boolean; noiseSuppression: boolean; deviceId?: { exact: string } } }): Promise<StreamLike>;
  createContext(): ContextLike;
  createWorkletNode(context: ContextLike, processorName: string): WorkletNodeLike;
  createObjectUrl(code: string): string;
  revokeObjectUrl(url: string): void;
}

interface Block {
  channels: number;
  samples: Float32Array;
}

const isBlock = (data: unknown): data is Block => {
  const block = data as Partial<Block> | null;
  return typeof block?.channels === "number" && block.samples instanceof Float32Array;
};

/** The deps over the real browser (used by the app; tests pass fakes). */
export function browserWebAudioDeps(): WebAudioDeps {
  return {
    getUserMedia: (constraints) => navigator.mediaDevices.getUserMedia(constraints) as Promise<StreamLike>,
    createContext: () => new AudioContext() as unknown as ContextLike,
    createWorkletNode: (context, name) => new AudioWorkletNode(context as unknown as AudioContext, name, { numberOfOutputs: 0 }) as unknown as WorkletNodeLike,
    createObjectUrl: (code) => URL.createObjectURL(new Blob([code], { type: "application/javascript" })),
    revokeObjectUrl: (url) => URL.revokeObjectURL(url),
  };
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

export function createWebAudioSource(deps: WebAudioDeps): AudioSource {
  const frames = subscribers<Int16Array>();
  const levels = subscribers<number>();
  const errors = subscribers<AudioSourceError>();
  let release: (() => Promise<void>) | null = null;
  let flushTail: () => void = () => undefined;

  const emitFrame = (pcm: Int16Array): void => {
    frames.emit(pcm);
    levels.emit(pcm16Level(pcm));
  };

  async function teardown(): Promise<void> {
    const current = release;
    release = null;
    if (current !== null) await current();
  }

  return {
    kind: AudioSourceKind.Web,
    async start({ deviceId }) {
      if (release !== null) throw new AudioSourceFailure(AudioSourceErrorKind.Failed, "already capturing");
      let stream: StreamLike | null = null;
      let context: ContextLike | null = null;
      let url: string | null = null;
      let node: WorkletNodeLike | null = null;
      let track: { track: TrackLike; onEnded: () => void }[] = [];
      const cleanup = async (): Promise<void> => {
        for (const { track: t, onEnded } of track) t.removeEventListener("ended", onEnded);
        node?.disconnect();
        stream?.getTracks().forEach((t) => t.stop());
        if (url !== null) deps.revokeObjectUrl(url);
        if (context !== null) await context.close().catch(() => undefined);
      };
      try {
        const audio = { echoCancellation: true, noiseSuppression: true, ...(deviceId === undefined ? {} : { deviceId: { exact: deviceId } }) };
        try {
          stream = await deps.getUserMedia({ audio });
        } catch (caught) {
          const mapped = mapMediaError(caught);
          throw new AudioSourceFailure(mapped.kind, mapped.message);
        }
        context = deps.createContext();
        url = deps.createObjectUrl(CAPTURE_PROCESSOR_SOURCE);
        await context.audioWorklet.addModule(url);
        node = deps.createWorkletNode(context, CAPTURE_PROCESSOR_NAME);
        const resampler = createResampler(context.sampleRate);
        const chunker = createChunker();
        node.port.onmessage = ({ data }) => {
          if (!isBlock(data)) return;
          const mono16k = resampler.push(downmixToMono(data.samples, data.channels));
          for (const frame of chunker.push(floatToPcm16(mono16k))) emitFrame(frame);
        };
        flushTail = () => {
          const tail = chunker.flush();
          if (tail !== null) emitFrame(tail);
        };
        const source = context.createMediaStreamSource(stream);
        source.connect(node);
        track = stream.getTracks().map((t) => {
          const onEnded = (): void => errors.emit({ kind: AudioSourceErrorKind.DeviceLost, message: "The microphone was unplugged or turned off" });
          t.addEventListener("ended", onEnded);
          return { track: t, onEnded };
        });
        await context.resume();
        release = async () => {
          await cleanup();
        };
      } catch (caught) {
        await cleanup();
        const mapped = toSourceError(caught);
        throw new AudioSourceFailure(mapped.kind, mapped.message);
      }
    },
    async stop() {
      flushTail();
      flushTail = () => undefined;
      await teardown();
    },
    onFrame: frames.add,
    onLevel: levels.add,
    onError: errors.add,
  };
}
