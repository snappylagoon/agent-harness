import { describe, expect, test } from "bun:test";

import { AudioSourceErrorKind } from "@agent-harness/app/features/dictation/AudioSource";
import {
  createNativeAudioSource, NativeDictationCommand as C, nativeCaptureAvailable, NativeMessageKind as M, type ChannelLike, type NativeCaptureMessage,
} from "@agent-harness/app/features/dictation/NativeAudioSource";

function b64(samples: number[]): string {
  const bytes = new Uint8Array(samples.length * 2);
  const view = new DataView(bytes.buffer);
  samples.forEach((s, i) => view.setInt16(i * 2, s, true));
  return btoa(String.fromCharCode(...bytes));
}

function world(handler: (command: string, args?: Record<string, unknown>) => unknown = () => undefined) {
  const calls: { command: string; args?: Record<string, unknown> }[] = [];
  let channel: ChannelLike | null = null;
  const source = createNativeAudioSource(
    async (command, args) => {
      calls.push({ command, ...(args === undefined ? {} : { args }) });
      const result = handler(command, args);
      if (result instanceof Error) throw result;
      return result;
    },
    () => (channel = { onmessage: () => undefined }),
  );
  return { source, calls, send: (message: NativeCaptureMessage) => channel!.onmessage(message) };
}

describe("native source", () => {
  test("start hands the channel and the device to the shell", async () => {
    const w = world();
    await w.source.start({ deviceId: "mic1" });
    expect(w.calls[0]!.command).toBe(C.Start);
    expect(w.calls[0]!.args).toMatchObject({ deviceId: "mic1" });
    expect(w.calls[0]!.args!.onFrame).toBeDefined();
  });

  test("frames, levels and errors reach the subscribers", async () => {
    const w = world();
    const frames: number[][] = [];
    const levels: number[] = [];
    const errors: string[] = [];
    w.source.onFrame((f) => frames.push([...f]));
    w.source.onLevel((l) => levels.push(l));
    w.source.onError((e) => errors.push(e.kind));
    await w.source.start({});
    w.send({ kind: M.Frame, pcm_b64: b64([1, -2, 32767]) });
    w.send({ kind: M.Level, level: 0.25 });
    w.send({ kind: M.Error, error_kind: "device_lost", message: "gone" });
    w.send({ kind: M.Error, error_kind: "something_else", message: "?" });
    expect(frames).toEqual([[1, -2, 32767]]);
    expect(levels).toEqual([0.25]);
    expect(errors).toEqual([AudioSourceErrorKind.DeviceLost, AudioSourceErrorKind.Failed]);
  });

  test("stop calls the shell once and a second stop does nothing", async () => {
    const w = world();
    await w.source.start({});
    await w.source.stop();
    await w.source.stop();
    expect(w.calls.map((c) => c.command)).toEqual([C.Start, C.Stop]);
  });

  test("a refused start rejects with a kind and can start again", async () => {
    let refuse = true;
    const w = world(() => (refuse ? Object.assign(new Error("denied"), { kind: "permission_denied" }) : undefined));
    expect(await w.source.start({}).catch((e: { kind: string }) => e.kind)).toBe(AudioSourceErrorKind.PermissionDenied);
    refuse = false;
    await w.source.start({});
    expect(w.calls.length).toBe(2);
  });
});

describe("nativeCaptureAvailable", () => {
  test.each([
    ["true", () => true, true],
    ["false", () => false, false],
    ["not a bool", () => "yes", false],
    ["the command fails (plain page)", () => Promise.reject(new Error("no bridge")), false],
  ])("%s", async (_n, handler, expected) => {
    expect(await nativeCaptureAvailable(async () => handler())).toBe(expected);
  });
});
