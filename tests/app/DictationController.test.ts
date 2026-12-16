import { describe, expect, test } from "bun:test";

import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { DEMO_PHRASE } from "@agent-harness/app/demo/Speech";
import { AudioSourceErrorKind } from "@agent-harness/app/features/dictation/AudioSource";
import { SPEECH_FRAME_BYTES } from "@agent-harness/core/Speech";
import { createDictationController, pcm16ToBase64, type DictationTimers, type SpeechApi } from "@agent-harness/app/features/dictation/DictationController";
import { DictationErrorReason as R, DictationPhase as P, NO_SPEECH_CLEAR_MS } from "@agent-harness/app/features/dictation/DictationState";
import { createFakeAudioSource } from "@agent-harness/app/features/dictation/FakeAudioSource";
import { AudioSourceFailure } from "@agent-harness/app/features/dictation/SourceFailure";

import { until } from "./CountingClient";

// The session controller on the demo's scripted engine (full path) and on a hand-driven speech api (ordering, stale runs, retry).

const loud = () => Int16Array.from({ length: 1600 }, () => 8000);

function fakeTimers() {
  const pending: { cb: () => void; ms: number }[] = [];
  const timers: DictationTimers = { set: (cb, ms) => (pending.push({ cb, ms }), pending.length - 1), clear: (h) => void (pending[h as number] = { cb: () => undefined, ms: -1 }) };
  return { timers, pending };
}

async function demoWorld(options: { download?: boolean } = {}) {
  const demo = createDemoBackend({ validate: true });
  if (options.download !== false) {
    await demo.client.speech.download({ consent: true });
    await demo.client.speech.status();
    await demo.client.speech.status();
  }
  const source = createFakeAudioSource();
  const commits: string[] = [];
  const controller = createDictationController({ speech: demo.client.speech as unknown as SpeechApi, source, language: "en", onCommit: (text) => commits.push(text) });
  const listen = async () => {
    void controller.start();
    await until(() => controller.getState().phase === P.Listening, "listening");
  };
  return { demo, source, commits, controller, listen };
}

describe("on the demo engine", () => {
  test("start, listen, phrase, stop, commit", async () => {
    const w = await demoWorld();
    await w.listen();
    for (let i = 0; i < 3; i++) w.source.emitFrame(loud());
    await until(() => w.controller.getState().phase === P.Listening && (w.controller.getState() as { queuedPhrases: string[] }).queuedPhrases.length === 1, "phrase");
    expect(w.controller.getView().level).toBeGreaterThan(0);
    await w.controller.stop();
    await until(() => w.commits.length === 1, "commit");
    expect(w.commits).toEqual([DEMO_PHRASE]);
    expect(w.controller.getState().phase).toBe(P.Idle);
    expect(w.source.running).toBe(false);
  });

  test("cancel discards and commits nothing", async () => {
    const w = await demoWorld();
    await w.listen();
    w.source.emitFrame(loud());
    await w.controller.cancel();
    expect(w.controller.getState().phase).toBe(P.Idle);
    expect(w.source.running).toBe(false);
    expect(w.commits).toEqual([]);
  });

  test("a second start while busy is refused", async () => {
    const w = await demoWorld();
    await w.listen();
    expect(await w.controller.start()).toBe(false);
    expect(w.controller.getView().canStart).toBe(false);
  });

  test("model missing is an error with its reason", async () => {
    const w = await demoWorld({ download: false });
    await w.controller.start();
    expect(w.controller.getView()).toMatchObject({ phase: P.Error, error: R.ModelMissing, canStart: true });
  });

  test("permission denied by the source", async () => {
    const w = await demoWorld();
    w.source.start = async () => {
      throw new AudioSourceFailure(AudioSourceErrorKind.PermissionDenied, "no");
    };
    await w.controller.start();
    expect(w.controller.getView()).toMatchObject({ phase: P.Error, error: R.Microphone });
  });

  test("the device lost while listening says the microphone was lost", async () => {
    const w = await demoWorld();
    await w.listen();
    w.source.emitError({ kind: AudioSourceErrorKind.DeviceLost, message: "unplugged" });
    expect(w.controller.getView()).toMatchObject({ phase: P.Error, error: R.DeviceLost });
    expect(w.commits).toEqual([]);
  });

  test("no frame heard: no speech, then it clears itself", async () => {
    const demo = createDemoBackend({ validate: true });
    await demo.client.speech.download({ consent: true });
    await demo.client.speech.status();
    await demo.client.speech.status();
    const t = fakeTimers();
    const source = createFakeAudioSource();
    const controller = createDictationController({ speech: demo.client.speech as unknown as SpeechApi, source, onCommit: () => undefined, timers: t.timers });
    void controller.start();
    await until(() => controller.getState().phase === P.Listening, "listening");
    await controller.stop();
    await until(() => controller.getState().phase === P.Error, "no speech");
    expect(controller.getView().error).toBe(R.NoSpeech);
    expect(t.pending.map((p) => p.ms)).toEqual([NO_SPEECH_CLEAR_MS]);
    t.pending[0]!.cb();
    expect(controller.getState().phase).toBe(P.Idle);
  });

  test("dispose releases the source and stops notifying", async () => {
    const w = await demoWorld();
    await w.listen();
    let notified = 0;
    w.controller.subscribe(() => notified++);
    await w.controller.dispose();
    expect(w.source.running).toBe(false);
    expect(await w.controller.start()).toBe(false);
    expect(notified).toBe(0);
  });
});

/** A speech api the test drives by hand: the events of the stream are pushed, the acks are released one at a time. */
function scripted() {
  const events: unknown[] = [];
  const wakers: (() => void)[] = [];
  const calls = { start: [] as unknown[], audio: [] as { seq: number; pcmB64: string }[], stop: [] as { cancel?: boolean; run: number }[] };
  const acks: (() => void)[] = [];
  let holdAcks = false;
  const api: SpeechApi = {
    async start(input) {
      calls.start.push(input);
      return { sessionId: "sp_1", run: input.run };
    },
    audio(input) {
      calls.audio.push({ seq: input.seq, pcmB64: input.pcmB64 });
      return holdAcks ? new Promise<void>((resolve) => acks.push(resolve)) : Promise.resolve();
    },
    async stop(input) {
      calls.stop.push({ run: input.run, ...(input.cancel === undefined ? {} : { cancel: input.cancel }) });
    },
    follow() {
      let at = 0;
      let closed = false;
      return {
        close: () => {
          closed = true;
          for (const wake of wakers.splice(0)) wake();
        },
        async *[Symbol.asyncIterator]() {
          while (!closed) {
            if (at < events.length) yield events[at++];
            else await new Promise<void>((resolve) => wakers.push(resolve));
          }
        },
      };
    },
  };
  return {
    api,
    calls,
    push: (event: unknown) => {
      events.push(event);
      for (const wake of wakers.splice(0)) wake();
    },
    holdAcks: () => void (holdAcks = true),
    ack: () => acks.shift()?.(),
  };
}

async function scriptedWorld() {
  const speech = scripted();
  const source = createFakeAudioSource();
  const commits: string[] = [];
  const controller = createDictationController({ speech: speech.api, source, onCommit: (text) => commits.push(text) });
  await controller.start();
  return { speech, source, commits, controller };
}

describe("on a scripted host", () => {
  test("an event of another run is ignored", async () => {
    const w = await scriptedWorld();
    w.speech.push({ kind: "phrase", run: 99, text: "old" });
    w.speech.push({ kind: "phrase", run: 1, text: "new" });
    await until(() => (w.controller.getState() as { queuedPhrases: string[] }).queuedPhrases.length > 0, "phrase");
    expect((w.controller.getState() as { queuedPhrases: string[] }).queuedPhrases).toEqual(["new"]);
  });

  test("at most two frames wait for an ack, none are dropped, in order", async () => {
    const w = await scriptedWorld();
    w.speech.holdAcks();
    for (let i = 0; i < 5; i++) w.source.emitFrame(loud());
    expect(w.speech.calls.audio.map((c) => c.seq)).toEqual([0, 1]);
    w.speech.ack();
    await until(() => w.speech.calls.audio.length === 3, "third frame");
    w.speech.ack();
    w.speech.ack();
    await until(() => w.speech.calls.audio.length === 5, "all frames");
    expect(w.speech.calls.audio.map((c) => c.seq)).toEqual([0, 1, 2, 3, 4]);
  });

  test("stop waits for the acks before telling the host", async () => {
    const w = await scriptedWorld();
    w.speech.holdAcks();
    w.source.emitFrame(loud());
    const stopping = w.controller.stop();
    await Promise.resolve();
    expect(w.speech.calls.stop).toEqual([]);
    w.speech.ack();
    await stopping;
    expect(w.speech.calls.stop).toEqual([{ run: 1 }]);
  });

  test("a failed transcription is retried on the same host session", async () => {
    const w = await scriptedWorld();
    await w.controller.stop();
    w.speech.push({ kind: "error", run: 1, code: "a_code_the_app_does_not_know" });
    await until(() => w.controller.getState().phase === P.Error, "error");
    expect(w.controller.getView()).toMatchObject({ error: R.Transcription, canRetry: true });
    await w.controller.retry();
    expect(w.speech.calls.stop.map((c) => c.run)).toEqual([1, 1]);
    w.speech.push({ kind: "final", run: 1, text: "again" });
    await until(() => w.commits.length === 1, "commit");
    expect(w.commits).toEqual(["again"]);
  });

  test.each<{ name: string; pcm: number[]; bytes: number[] | null }>([
    { name: "known samples", pcm: [16384, -32768, 1, 0], bytes: [0x00, 0x40, 0x00, 0x80, 0x01, 0x00, 0x00, 0x00] },
    { name: "a full 100 ms frame is SPEECH_FRAME_BYTES", pcm: new Array(1600).fill(7), bytes: null },
  ])("the frame wire form is little endian Int16: $name", ({ pcm, bytes }) => {
    const out = Uint8Array.from(atob(pcm16ToBase64(Int16Array.from(pcm))), (c) => c.charCodeAt(0));
    if (bytes === null) expect(out.length).toBe(SPEECH_FRAME_BYTES);
    else expect([...out]).toEqual(bytes);
  });
});
