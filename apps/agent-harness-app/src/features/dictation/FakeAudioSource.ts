import { pcm16Level } from "./Audio";
import { AudioSourceKind, type AudioSource, type AudioSourceError, type AudioSourceStartOptions, type Unsubscribe } from "./AudioSource";

export interface FakeAudioSource extends AudioSource {
  running: boolean;
  startCalls: AudioSourceStartOptions[];
  /** Delivers a frame (and its level) to the subscribers while running. */
  emitFrame(pcm: Int16Array): void;
  emitError(error: AudioSourceError): void;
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

/** A drivable source for tests: no device, no timers. */
export function createFakeAudioSource(kind: AudioSourceKind = AudioSourceKind.Web): FakeAudioSource {
  const frames = subscribers<Int16Array>();
  const levels = subscribers<number>();
  const errors = subscribers<AudioSourceError>();
  const source: FakeAudioSource = {
    kind,
    running: false,
    startCalls: [],
    async start(options) {
      source.startCalls.push(options);
      source.running = true;
    },
    async stop() {
      source.running = false;
    },
    onFrame: frames.add,
    onLevel: levels.add,
    onError: errors.add,
    emitFrame(pcm) {
      if (!source.running) return;
      frames.emit(pcm);
      levels.emit(pcm16Level(pcm));
    },
    emitError(error) {
      source.running = false;
      errors.emit(error);
    },
  };
  return source;
}
