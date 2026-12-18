import { describe, expect, test } from "bun:test";

import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { DEMO_PHRASE } from "@agent-harness/app/demo/Speech";
import { AudioSourceErrorKind } from "@agent-harness/app/features/dictation/AudioSource";
import { SPEECH_FRAME_BYTES, type SpeechEarly, type SpeechVad } from "@agent-harness/core/Speech";
import { createDictationController, pcm16ToBase64, type DictationTimers, type SpeechApi } from "@agent-harness/app/features/dictation/DictationController";
import type { Span } from "@agent-harness/app/features/dictation/Commit";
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

/** A Live recording on the scripted host: the draft is a string the world edits through onInsert and onCommit, like the composer does. */
async function liveWorld() {
  const speech = scripted();
  const source = createFakeAudioSource();
  const box = { draft: "" };
  const commits: string[] = [];
  const inserts: { text: string; at: Span | null }[] = [];
  let place = true;
  const controller = createDictationController({
    speech: speech.api,
    source,
    voice: () => ({ language: undefined, deviceId: null, liveText: true }),
    onInsert: (text, at) => {
      inserts.push({ text, at });
      if (!place) return null;
      const start = at === null ? box.draft.length : at.end;
      const lead = start > 0 ? " " : "";
      box.draft = box.draft.slice(0, start) + lead + text + box.draft.slice(start);
      return { start, end: start + lead.length + text.length };
    },
    onCommit: (text) => {
      commits.push(text);
      box.draft += (box.draft === "" ? "" : " ") + text;
    },
  });
  await controller.start();
  return { speech, source, box, commits, inserts, controller, noPlace: () => void (place = false) };
}

describe("the detector and early transcription on speech.start", () => {
  test.each<[string, { vad?: SpeechVad; early?: SpeechEarly }, object]>([
    ["are sent when the voice preference has them", { vad: "adaptive", early: "off" }, { vad: "adaptive", early: "off" }],
    ["are left out when it has none", {}, {}],
  ])("%s", async (_name, voice, expected) => {
    const speech = scripted();
    const controller = createDictationController({ speech: speech.api, source: createFakeAudioSource(), voice: () => ({ language: undefined, deviceId: null, ...voice }), onCommit: () => undefined });
    await controller.start();
    expect(speech.calls.start).toEqual([{ run: 1, ...expected }]);
  });
});

describe("a live recording on a scripted host", () => {
  test("each phrase is inserted before stop and the final adds only the rest", async () => {
    const w = await liveWorld();
    w.speech.push({ kind: "phrase", run: 1, text: "hello there" });
    await until(() => w.box.draft === "hello there", "first phrase");
    w.speech.push({ kind: "phrase", run: 1, text: "my friend" });
    await until(() => w.box.draft === "hello there my friend", "second phrase");
    expect(w.inserts.map((i) => i.at)).toEqual([null, { start: 0, end: 11 }]);
    expect(w.commits).toEqual([]);
    await w.controller.stop();
    w.speech.push({ kind: "final", run: 1, text: "hello there my friend again" });
    await until(() => w.commits.length === 1, "rest");
    expect(w.commits).toEqual(["again"]);
    expect(w.controller.getState().phase).toBe(P.Idle);
  });

  test("a final with nothing beyond the inserted phrases commits nothing", async () => {
    const w = await liveWorld();
    w.speech.push({ kind: "phrase", run: 1, text: "all of it" });
    await until(() => w.box.draft === "all of it", "phrase");
    await w.controller.stop();
    w.speech.push({ kind: "final", run: 1, text: "all of it" });
    await until(() => w.controller.getState().phase === P.Idle, "idle");
    expect(w.commits).toEqual([]);
  });

  test("cancel keeps the text already inserted", async () => {
    const w = await liveWorld();
    w.speech.push({ kind: "phrase", run: 1, text: "keep me" });
    await until(() => w.box.draft === "keep me", "phrase");
    await w.controller.cancel();
    expect(w.controller.getState().phase).toBe(P.Idle);
    expect(w.box.draft).toBe("keep me");
    expect(w.commits).toEqual([]);
  });

  test("a cleared draft falls back to Buffer: later phrases wait for the end", async () => {
    const w = await liveWorld();
    w.speech.push({ kind: "phrase", run: 1, text: "first" });
    await until(() => w.inserts.length === 1, "first phrase");
    w.box.draft = "";
    w.controller.draftEdited({ start: 0, deleted: 5, inserted: 0 });
    w.controller.draftCleared();
    w.speech.push({ kind: "phrase", run: 1, text: "second" });
    await until(() => (w.controller.getState() as { queuedPhrases?: string[] }).queuedPhrases?.length === 1, "queued");
    expect(w.inserts).toHaveLength(1);
    await w.controller.stop();
    w.speech.push({ kind: "final", run: 1, text: "first second" });
    await until(() => w.commits.length === 1, "commit");
    expect(w.commits).toEqual(["second"]);
  });

  test("a session change falls back to Buffer the same way", async () => {
    const w = await liveWorld();
    w.controller.sessionChanged();
    w.speech.push({ kind: "phrase", run: 1, text: "elsewhere" });
    await until(() => (w.controller.getState() as { queuedPhrases?: string[] }).queuedPhrases?.length === 1, "queued");
    expect(w.inserts).toEqual([]);
  });

  test("a phrase the owner cannot place goes to onCommit and the recording continues as Buffer", async () => {
    const w = await liveWorld();
    w.noPlace();
    w.speech.push({ kind: "phrase", run: 1, text: "lost?" });
    await until(() => w.commits.length === 1, "commit");
    expect(w.commits).toEqual(["lost?"]);
    expect(w.controller.getState()).toMatchObject({ phase: P.Listening, mode: "buffer" });
  });

  test("a host partial shows as the interim text and the next phrase clears it", async () => {
    const w = await liveWorld();
    w.speech.push({ kind: "partial", run: 1, text: "hel" });
    await until(() => w.controller.getView().interim === "hel", "interim");
    expect(w.inserts).toEqual([]);
    w.speech.push({ kind: "phrase", run: 1, text: "hello" });
    await until(() => w.controller.getView().interim === "", "cleared");
    expect(w.inserts.length).toBe(1);
  });

  test("a Buffer recording (live text off) inserts nothing before the end", async () => {
    const w = await scriptedWorld();
    w.speech.push({ kind: "phrase", run: 1, text: "wait" });
    await until(() => (w.controller.getState() as { queuedPhrases?: string[] }).queuedPhrases?.length === 1, "queued");
    expect(w.commits).toEqual([]);
    expect(w.controller.getView().interim).toBe("");
  });
});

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
