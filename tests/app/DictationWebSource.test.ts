import { describe, expect, test } from "bun:test";

import { AudioSourceErrorKind } from "@agent-harness/app/features/dictation/AudioSource";
import { CAPTURE_PROCESSOR_NAME, CAPTURE_PROCESSOR_SOURCE } from "@agent-harness/app/features/dictation/AudioWorklet";
import { createWebAudioSource, type ContextLike, type TrackLike, type WebAudioDeps, type WorkletNodeLike } from "@agent-harness/app/features/dictation/WebAudioSource";

function world(options: { sampleRate?: number; reject?: { name: string } } = {}) {
  const log: string[] = [];
  const ended: (() => void)[] = [];
  const track: TrackLike = {
    stop: () => void log.push("track.stop"),
    addEventListener: (_t, cb) => void ended.push(cb),
    removeEventListener: () => void log.push("track.unlisten"),
  };
  let constraints: unknown = null;
  let node!: WorkletNodeLike;
  const context: ContextLike = {
    sampleRate: options.sampleRate ?? 16000,
    destination: {},
    audioWorklet: { addModule: async (url) => void log.push(`module:${url}`) },
    createMediaStreamSource: () => ({ connect: () => void log.push("connect"), disconnect: () => undefined }),
    resume: async () => void log.push("resume"),
    close: async () => void log.push("context.close"),
  };
  const deps: WebAudioDeps = {
    getUserMedia: async (c) => {
      constraints = c;
      if (options.reject !== undefined) throw Object.assign(new Error("nope"), options.reject);
      return { getTracks: () => [track] };
    },
    createContext: () => context,
    createWorkletNode: (_c, name) => {
      log.push(`node:${name}`);
      node = { port: { onmessage: null }, connect: () => undefined, disconnect: () => void log.push("node.disconnect") };
      return node;
    },
    createObjectUrl: () => "blob:x",
    revokeObjectUrl: () => void log.push("revoke"),
  };
  const source = createWebAudioSource(deps);
  const post = (channels: number, samples: number[]) => node.port.onmessage!({ data: { channels, samples: Float32Array.from(samples) } });
  return { source, log, ended, post, constraints: () => constraints };
}

describe("web source", () => {
  test("asks for echo cancellation, noise suppression and the device, and loads the worklet from a blob", async () => {
    const w = world();
    await w.source.start({ deviceId: "mic1" });
    expect(w.constraints()).toEqual({ audio: { echoCancellation: true, noiseSuppression: true, deviceId: { exact: "mic1" } } });
    expect(w.log).toContain("module:blob:x");
    expect(w.log).toContain(`node:${CAPTURE_PROCESSOR_NAME}`);
  });

  test("16 kHz mono blocks become exact 1600 sample frames with a level", async () => {
    const w = world();
    const frames: Int16Array[] = [];
    const levels: number[] = [];
    w.source.onFrame((f) => frames.push(f));
    w.source.onLevel((l) => levels.push(l));
    await w.source.start({});
    w.post(1, new Array(1000).fill(0.5));
    expect(frames.length).toBe(0);
    w.post(1, new Array(1000).fill(0.5));
    expect(frames.map((f) => f.length)).toEqual([1600]);
    expect(levels[0]).toBeCloseTo(0.5, 1);
  });

  test("48 kHz stereo is downmixed and resampled to 16 kHz", async () => {
    const w = world({ sampleRate: 48000 });
    const frames: Int16Array[] = [];
    w.source.onFrame((f) => frames.push(f));
    await w.source.start({});
    // 4800 stereo frames at 48 kHz are 100 ms
    w.post(2, new Array(4800 * 2 + 6).fill(0.25));
    expect(frames.length).toBe(1);
    expect(frames[0]!.length).toBe(1600);
  });

  test("stop flushes the last partial frame and releases everything", async () => {
    const w = world();
    const frames: Int16Array[] = [];
    w.source.onFrame((f) => frames.push(f));
    await w.source.start({});
    w.post(1, new Array(300).fill(0.5));
    await w.source.stop();
    expect(frames.map((f) => f.length)).toEqual([1600]);
    expect(w.log).toEqual(expect.arrayContaining(["track.stop", "node.disconnect", "revoke", "context.close"]));
  });

  test("a track that ends is a lost device", async () => {
    const w = world();
    const kinds: string[] = [];
    w.source.onError((e) => kinds.push(e.kind));
    await w.source.start({});
    w.ended[0]!();
    expect(kinds).toEqual([AudioSourceErrorKind.DeviceLost]);
  });

  test.each([
    ["NotAllowedError", AudioSourceErrorKind.PermissionDenied],
    ["SecurityError", AudioSourceErrorKind.PermissionDenied],
    ["NotFoundError", AudioSourceErrorKind.Failed],
    ["AbortError", AudioSourceErrorKind.Failed],
  ])("getUserMedia %s rejects as %s", async (name, kind) => {
    const w = world({ reject: { name } });
    expect(await w.source.start({}).catch((e: { kind: string }) => e.kind)).toBe(kind);
  });
});

describe("the worklet source text", () => {
  test("registers the processor and posts a batch of interleaved blocks", () => {
    const posted: { channels: number; samples: Float32Array }[] = [];
    let registered = "";
    let Processor: (new () => { process(inputs: Float32Array[][]): boolean; port: unknown }) | null = null;
    class Base {
      port = { postMessage: (m: { channels: number; samples: Float32Array }) => void posted.push(m) };
    }
    new Function("AudioWorkletProcessor", "registerProcessor", CAPTURE_PROCESSOR_SOURCE)(Base, (name: string, ctor: typeof Processor) => {
      registered = name;
      Processor = ctor;
    });
    expect(registered).toBe(CAPTURE_PROCESSOR_NAME);
    const p = new Processor!();
    const quantum = [Float32Array.from({ length: 128 }, () => 0.1), Float32Array.from({ length: 128 }, () => 0.3)];
    for (let i = 0; i < 8; i++) p.process([quantum]);
    expect(posted.length).toBe(1);
    expect(posted[0]!.channels).toBe(2);
    expect(posted[0]!.samples.length).toBe(8 * 128 * 2);
    expect([posted[0]!.samples[0], posted[0]!.samples[1]].map((v) => Math.round(v! * 10))).toEqual([1, 3]);
  });
});
