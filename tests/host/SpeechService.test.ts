import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { SPEECH_MAX_FRAMES_IN_FLIGHT, SpeechEventKind, SpeechModelState } from "@agent-harness/core/Speech";
import { FakeEngine, FakeEngineDriver } from "@agent-harness/host/speech/FakeEngine";
import type { FakeStep } from "@agent-harness/host/speech/FakeEngine";
import { pcmToB64 } from "@agent-harness/host/speech/EngineProtocol";
import { ModelManager } from "@agent-harness/host/speech/ModelManager";
import { SessionEventKind, SessionPhase, idleSession, reduceSession } from "@agent-harness/host/speech/SessionState";
import type { SessionEvent, SessionState } from "@agent-harness/host/speech/SessionState";
import { SpeechService } from "@agent-harness/host/speech/SpeechService";
import type { SpeechEvent } from "@agent-harness/host/speech/SpeechService";

// The session service with a fake engine and a model made ready by a fake download. Frames: S (loud) or . (quiet), 100 ms each; the hangover is 6 quiet frames.

const loud = pcmToB64(new Float32Array(1600).fill(0.2));
const quiet = pcmToB64(new Float32Array(1600));
const BODY = new TextEncoder().encode("model");

async function setup(script: FakeStep[] = [], over: { available?: boolean } = {}) {
  const { createHash } = await import("node:crypto");
  const models = new ModelManager({
    dataDir: mkdtempSync(join(tmpdir(), "speech-svc-")),
    entry: { id: "m", name: "m", url: "https://example.test/m", fileName: "m.gguf", sizeBytes: BODY.length, sha256: createHash("sha256").update(BODY).digest("hex"), revision: "r", licence: "l", sourceUrl: "s" },
    fetch: (async () => new Response(BODY)) as unknown as typeof fetch,
  });
  models.download(true);
  await models.idle();
  const engine = new FakeEngine(script);
  const driver = new FakeEngineDriver(engine, over.available === false ? { available: false, reason: "no engine here" } : { available: true });
  const service = new SpeechService({ driver, models, idleUnloadMs: 20 });
  return { service, engine, models };
}

type Service = Awaited<ReturnType<typeof setup>>["service"];

/** Sends the pattern one frame per call, waiting for each to be processed (the in-flight limit is tested on its own). */
async function feed(service: Service, started: { sessionId: string; run: number }, pattern: string, from = 0): Promise<void> {
  let seq = from;
  for (const symbol of pattern) {
    service.audio({ sessionId: started.sessionId, run: started.run, seq: seq++, pcmB64: symbol === "S" ? loud : quiet });
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

async function collect(service: Service, sessionId: string): Promise<SpeechEvent[]> {
  const events: SpeechEvent[] = [];
  for await (const item of service.follow({ sessionId })) {
    events.push(item.event);
  }
  return events;
}

describe("SpeechService", () => {
  test("phrases come in order, stop flushes the rest and sends final", async () => {
    const { service } = await setup(["hello there", "second", "tail"]);
    const started = await service.start({ run: 4 });
    await feed(service, started, "SS......SS......SS");
    await service.stop({ ...started });
    expect(await collect(service, started.sessionId)).toEqual([
      { kind: SpeechEventKind.Phrase, run: 4, text: "hello there" },
      { kind: SpeechEventKind.Phrase, run: 4, text: "second" },
      { kind: SpeechEventKind.Phrase, run: 4, text: "tail" },
      { kind: SpeechEventKind.Final, run: 4, text: "hello there second tail" },
      { kind: SpeechEventKind.Ended, run: 4 },
    ]);
  });

  test("nothing heard: empty, then ended", async () => {
    const { service } = await setup([""]);
    const started = await service.start({ run: 1 });
    await feed(service, started, "SS");
    await service.stop({ ...started });
    expect((await collect(service, started.sessionId)).map((event) => event.kind)).toEqual([SpeechEventKind.Empty, SpeechEventKind.Ended]);
  });

  test("cancel discards: nothing is transcribed, only ended", async () => {
    const { service, engine } = await setup(["never"]);
    const started = await service.start({ run: 1 });
    await feed(service, started, "SS");
    await service.stop({ ...started, cancel: true });
    expect((await collect(service, started.sessionId)).map((event) => event.kind)).toEqual([SpeechEventKind.Ended]);
    expect(engine.calls).toEqual([]);
  });

  test.each([
    { name: "a second start while listening is busy", code: AiErrorCode.SpeechSessionBusy },
  ])("$name", async ({ code }) => {
    const { service } = await setup();
    await service.start({ run: 1 });
    await expect(service.start({ run: 2 })).rejects.toMatchObject({ code });
  });

  test("a session can start again after it ended", async () => {
    const { service } = await setup();
    const first = await service.start({ run: 1 });
    await service.stop({ ...first, cancel: true });
    expect((await service.start({ run: 2 })).run).toBe(2);
  });

  test("start is refused when the model is not ready", async () => {
    const { service, models } = await setup();
    models.remove();
    await expect(service.start({ run: 1 })).rejects.toMatchObject({ code: AiErrorCode.SpeechModelMissing });
    expect(models.status().state).toBe(SpeechModelState.NotDownloaded);
  });

  test("start is refused when the engine is not available", async () => {
    const { service } = await setup([], { available: false });
    await expect(service.start({ run: 1 })).rejects.toMatchObject({ code: AiErrorCode.SpeechNotAvailable, message: "no engine here" });
  });

  test("an engine that does not load fails the start and frees the slot", async () => {
    const { service, engine } = await setup(["x"]);
    engine.loadError = "bad library";
    await expect(service.start({ run: 1 })).rejects.toMatchObject({ code: AiErrorCode.SpeechEngineFailed });
    engine.loadError = null;
    expect((await service.start({ run: 2 })).run).toBe(2);
  });

  test("an engine crash ends the session with an error event and the service goes on", async () => {
    const { service } = await setup([{ crash: true }, "again"]);
    const started = await service.start({ run: 1 });
    await feed(service, started, "SS......");
    expect(await collect(service, started.sessionId)).toEqual([
      { kind: SpeechEventKind.Error, run: 1, code: AiErrorCode.SpeechEngineFailed },
      { kind: SpeechEventKind.Ended, run: 1 },
    ]);
    expect(() => service.audio({ sessionId: started.sessionId, run: 1, seq: 8, pcmB64: loud })).toThrow(expect.objectContaining({ code: AiErrorCode.SpeechEngineFailed }));
    const next = await service.start({ run: 2 });
    await feed(service, next, "SS......");
    await service.stop({ ...next });
    expect((await collect(service, next.sessionId))[0]).toEqual({ kind: SpeechEventKind.Phrase, run: 2, text: "again" });
  });

  test("a frame of another run is refused and changes nothing", async () => {
    const { service } = await setup();
    const started = await service.start({ run: 5 });
    expect(() => service.audio({ sessionId: started.sessionId, run: 4, seq: 0, pcmB64: loud })).toThrow(expect.objectContaining({ code: AiErrorCode.SpeechSessionNotFound }));
    await expect(service.stop({ sessionId: started.sessionId, run: 4 })).rejects.toMatchObject({ code: AiErrorCode.SpeechSessionNotFound });
    expect(service.phase).toBe(SessionPhase.Listening);
  });

  test.each([
    { name: "an unknown session", pattern: () => ({ sessionId: "nope", run: 0, seq: 0 }), code: AiErrorCode.SpeechSessionNotFound },
    { name: "a frame out of order", pattern: (id: string) => ({ sessionId: id, run: 1, seq: 3 }), code: AiErrorCode.InvalidInput },
  ])("audio: $name is refused", async ({ pattern, code }) => {
    const { service } = await setup();
    const started = await service.start({ run: 1 });
    expect(() => service.audio({ ...pattern(started.sessionId), pcmB64: loud })).toThrow(expect.objectContaining({ code }));
  });

  test("at most the in-flight limit of frames wait for the engine", async () => {
    const { service } = await setup([{ hang: true }]);
    const started = await service.start({ run: 1 });
    // the engine hangs on the first phrase: the frame that closed it is still unprocessed, so frames pile up behind it
    await feed(service, started, "SS......");
    for (let seq = 8; seq < 8 + SPEECH_MAX_FRAMES_IN_FLIGHT - 1; seq += 1) {
      service.audio({ sessionId: started.sessionId, run: 1, seq, pcmB64: quiet });
    }
    expect(() => service.audio({ sessionId: started.sessionId, run: 1, seq: 7 + SPEECH_MAX_FRAMES_IN_FLIGHT, pcmB64: quiet })).toThrow(expect.objectContaining({ code: AiErrorCode.InvalidInput }));
  });

  test("follow of an unknown session refuses at once", async () => {
    const { service } = await setup();
    expect(() => service.follow({ sessionId: "nope" })).toThrow(expect.objectContaining({ code: AiErrorCode.SpeechSessionNotFound }));
  });

  test("the engine is unloaded after the idle time", async () => {
    const { service, engine } = await setup();
    const started = await service.start({ run: 1 });
    await service.stop({ ...started, cancel: true });
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(engine.unloads).toBe(1);
  });
});

const S = SessionPhase;
const K = SessionEventKind;
const listening: SessionState = { phase: S.Listening, sessionId: "a", run: 1 };
const stopping: SessionState = { phase: S.Stopping, sessionId: "a", run: 1 };
const errored: SessionState = { phase: S.Error, sessionId: "a", run: 1, code: "c" };

describe("session reducer", () => {
  test.each<{ name: string; from: SessionState; event: SessionEvent; phase: SessionState["phase"] }>([
    { name: "idle + start", from: idleSession, event: { kind: K.Start, sessionId: "a", run: 1 }, phase: S.Listening },
    { name: "listening + start is busy (unchanged)", from: listening, event: { kind: K.Start, sessionId: "b", run: 2 }, phase: S.Listening },
    { name: "stopping + start is busy (unchanged)", from: stopping, event: { kind: K.Start, sessionId: "b", run: 2 }, phase: S.Stopping },
    { name: "error + start", from: errored, event: { kind: K.Start, sessionId: "b", run: 2 }, phase: S.Listening },
    { name: "listening + stop", from: listening, event: { kind: K.Stop, sessionId: "a" }, phase: S.Stopping },
    { name: "listening + cancel", from: listening, event: { kind: K.Cancel, sessionId: "a" }, phase: S.Idle },
    { name: "stopping + done", from: stopping, event: { kind: K.Done, sessionId: "a" }, phase: S.Idle },
    { name: "listening + done is ignored", from: listening, event: { kind: K.Done, sessionId: "a" }, phase: S.Listening },
    { name: "listening + fail", from: listening, event: { kind: K.Fail, sessionId: "a", code: "c" }, phase: S.Error },
    { name: "stale event of another session", from: listening, event: { kind: K.Cancel, sessionId: "other" }, phase: S.Listening },
    { name: "error + clear", from: errored, event: { kind: K.Clear, sessionId: "a" }, phase: S.Idle },
  ])("$name", ({ from, event, phase }) => {
    expect(reduceSession(from, event).phase).toBe(phase);
  });
});
