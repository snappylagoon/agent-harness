import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { SPEECH_MAX_QUEUED_FRAMES, SPEECH_SAMPLE_RATE, SpeechEventKind, SpeechVad } from "@agent-harness/core/Speech";
import type { LocalTranscriber } from "@agent-harness/core/LocalTranscriber";
import { bytesToBase64, decodeWav } from "@agent-harness/core/Wav";
import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import { DEFAULT_DICTATION_MODEL, SPEECH_FRAME_BYTES } from "@agent-harness/host/speech/Destination";
import { SpeechError } from "@agent-harness/host/speech/Engine";
import { SessionPhase } from "@agent-harness/host/speech/SessionState";
import { SpeechService } from "@agent-harness/host/speech/SpeechService";
import type { SpeechEvent } from "@agent-harness/host/speech/SpeechService";

// The session service with a fake `transcribe`; then the same path through a real host whose local provider is a fake engine.
// Frames: S (loud) or . (quiet), 100 ms of PCM16 each; the hangover is 6 quiet frames.

const pcmB64 = (level: number, samples = SPEECH_FRAME_BYTES / 2): string => bytesToBase64(new Uint8Array(new Int16Array(samples).fill(level).buffer));
const loud = pcmB64(6500);
const quiet = pcmB64(0);

type Call = { wav: Uint8Array; language: string | null; model: string };

function setup(script: Array<string | Error> = []) {
  const calls: Call[] = [];
  const service = new SpeechService({
    transcribe: async (wav, language, model) => {
      calls.push({ wav, language, model });
      const next = script.shift() ?? "";
      if (next instanceof Error) {
        throw next;
      }
      return next;
    },
  });
  return { service, calls };
}

type Started = { sessionId: string; run: number };

/** One frame per call, waiting for each to be processed (the in-flight limit is tested on its own). */
async function feed(service: SpeechService, started: Started, pattern: string, from = 0): Promise<void> {
  let seq = from;
  for (const symbol of pattern) {
    service.audio({ sessionId: started.sessionId, run: started.run, seq: seq++, pcmB64: symbol === "S" ? loud : quiet });
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

async function collect(service: SpeechService, sessionId: string): Promise<SpeechEvent[]> {
  const events: SpeechEvent[] = [];
  for await (const item of service.follow({ sessionId })) {
    events.push(item.event);
  }
  return events;
}

describe("SpeechService", () => {
  test("a phrase goes to transcribe as a 16 kHz WAV with the language and the model; stop sends final", async () => {
    const { service, calls } = setup(["hello there", "tail"]);
    const started = service.start({ run: 4, language: "en", model: "openai:whisper-1" });
    await feed(service, started, "SS......SS");
    await service.stop({ ...started });
    expect(await collect(service, started.sessionId)).toEqual([
      { kind: SpeechEventKind.Phrase, run: 4, text: "hello there" },
      { kind: SpeechEventKind.Phrase, run: 4, text: "tail" },
      { kind: SpeechEventKind.Final, run: 4, text: "hello there tail" },
      { kind: SpeechEventKind.Ended, run: 4 },
    ]);
    const first = calls[0]!;
    expect(new TextDecoder().decode(first.wav.subarray(0, 4))).toBe("RIFF");
    expect(new DataView(first.wav.buffer, first.wav.byteOffset).getUint32(24, true)).toBe(SPEECH_SAMPLE_RATE);
    expect(decodeWav(first.wav).length).toBeGreaterThan(0);
    expect(calls.map((call) => [call.language, call.model])).toEqual([["en", "openai:whisper-1"], ["en", "openai:whisper-1"]]);
  });

  test("the model defaults to the local address", async () => {
    const { service, calls } = setup(["x"]);
    const started = service.start({ run: 1 });
    await feed(service, started, "SS......");
    expect(calls[0]!.model).toBe(DEFAULT_DICTATION_MODEL);
  });

  test("a phrase the detector calls speech but with no audible 30 ms window never reaches transcribe", async () => {
    const calls: number[] = [];
    const service = new SpeechService({ transcribe: async () => (calls.push(1), "x"), vad: () => ({ isSpeech: () => true }) });
    const started = service.start({ run: 1 });
    await feed(service, started, "....");
    await service.stop({ ...started });
    expect(calls).toEqual([]);
    expect((await collect(service, started.sessionId)).map((event) => event.kind)).toEqual([SpeechEventKind.Empty, SpeechEventKind.Ended]);
  });

  test.each([
    { name: "adaptive hears a soft voice (-42 dBFS)", vad: SpeechVad.Adaptive, transcribed: 1 },
    { name: "energy (the default) does not", vad: undefined, transcribed: 0 },
  ])("start vad: $name", async ({ vad, transcribed }) => {
    const { service, calls } = setup(["soft"]);
    const started = service.start({ run: 1, ...(vad === undefined ? {} : { vad }) });
    const soft = pcmB64(260);
    for (let seq = 0; seq < 3; seq += 1) {
      service.audio({ sessionId: started.sessionId, run: started.run, seq, pcmB64: soft });
    }
    await service.stop({ ...started });
    await collect(service, started.sessionId);
    expect(calls.length).toBe(transcribed);
  });

  test("nothing heard: empty, then ended", async () => {
    const { service } = setup([""]);
    const started = service.start({ run: 1 });
    await feed(service, started, "SS");
    await service.stop({ ...started });
    expect((await collect(service, started.sessionId)).map((event) => event.kind)).toEqual([SpeechEventKind.Empty, SpeechEventKind.Ended]);
  });

  test("cancel discards: nothing is transcribed, only ended", async () => {
    const { service, calls } = setup(["never"]);
    const started = service.start({ run: 1 });
    await feed(service, started, "SS");
    await service.stop({ ...started, cancel: true });
    expect((await collect(service, started.sessionId)).map((event) => event.kind)).toEqual([SpeechEventKind.Ended]);
    expect(calls).toEqual([]);
  });

  test("a second start while listening is busy; after the end a start works", () => {
    const { service } = setup();
    const first = service.start({ run: 1 });
    expect(() => service.start({ run: 2 })).toThrow(expect.objectContaining({ code: AiErrorCode.SpeechSessionBusy }));
    void service.stop({ ...first, cancel: true });
    expect(service.start({ run: 3 }).run).toBe(3);
  });

  test("a transcription failure ends the session with the mapped code; the service goes on", async () => {
    const { service } = setup([new SpeechError(AiErrorCode.SpeechModelMissing, "gone"), "again"]);
    const started = service.start({ run: 1 });
    await feed(service, started, "SS......");
    expect(await collect(service, started.sessionId)).toEqual([
      { kind: SpeechEventKind.Error, run: 1, code: AiErrorCode.SpeechModelMissing, detail: "gone" },
      { kind: SpeechEventKind.Ended, run: 1 },
    ]);
    expect(() => service.audio({ sessionId: started.sessionId, run: 1, seq: 8, pcmB64: loud })).toThrow(expect.objectContaining({ code: AiErrorCode.SpeechEngineFailed }));
    const next = service.start({ run: 2 });
    await feed(service, next, "SS......");
    await service.stop({ ...next });
    expect((await collect(service, next.sessionId))[0]).toEqual({ kind: SpeechEventKind.Phrase, run: 2, text: "again" });
  });

  test("an unnamed failure is speech_engine_failed", async () => {
    const { service } = setup([new Error("boom")]);
    const started = service.start({ run: 1 });
    await feed(service, started, "SS......");
    expect((await collect(service, started.sessionId))[0]).toEqual({ kind: SpeechEventKind.Error, run: 1, code: AiErrorCode.SpeechEngineFailed, detail: "boom" });
  });

  test("a frame of another run is refused and changes nothing", async () => {
    const { service } = setup();
    const started = service.start({ run: 5 });
    expect(() => service.audio({ sessionId: started.sessionId, run: 4, seq: 0, pcmB64: loud })).toThrow(expect.objectContaining({ code: AiErrorCode.SpeechSessionNotFound }));
    await expect(service.stop({ sessionId: started.sessionId, run: 4 })).rejects.toMatchObject({ code: AiErrorCode.SpeechSessionNotFound });
    expect(service.phase).toBe(SessionPhase.Listening);
  });

  test.each([
    { name: "an unknown session", frame: () => ({ sessionId: "nope", run: 0, seq: 0, pcmB64: loud }), code: AiErrorCode.SpeechSessionNotFound },
    { name: "a frame out of order", frame: (id: string) => ({ sessionId: id, run: 1, seq: 3, pcmB64: loud }), code: AiErrorCode.InvalidInput },
    { name: "an odd length", frame: (id: string) => ({ sessionId: id, run: 1, seq: 0, pcmB64: bytesToBase64(new Uint8Array(3201)) }), code: AiErrorCode.InvalidInput },
    { name: "an empty frame", frame: (id: string) => ({ sessionId: id, run: 1, seq: 0, pcmB64: "" }), code: AiErrorCode.InvalidInput },
    { name: "a frame over twice the size", frame: (id: string) => ({ sessionId: id, run: 1, seq: 0, pcmB64: bytesToBase64(new Uint8Array(2 * SPEECH_FRAME_BYTES + 2)) }), code: AiErrorCode.InvalidInput },
  ])("audio: $name is refused", ({ frame, code }) => {
    const { service } = setup();
    const started = service.start({ run: 1 });
    expect(() => service.audio(frame(started.sessionId))).toThrow(expect.objectContaining({ code }));
  });

  describe("the queue of accepted frames (the ack means queued, not processed)", () => {
    /** A service whose first transcription waits: the frames after the closing one pile up in the queue. */
    async function blocked() {
      let release: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => (release = resolve));
      const logs: string[] = [];
      const service = new SpeechService({ transcribe: async () => (await gate, "kept"), log: (line) => logs.push(line) });
      const started = service.start({ run: 1 });
      await feed(service, started, "SS......");
      const send = (seq: number) => service.audio({ sessionId: started.sessionId, run: 1, seq, pcmB64: quiet });
      return { service, started, send, release, logs };
    }

    test.each([
      { name: "well below the cap", extra: 3, refused: false },
      { name: "one below the cap", extra: SPEECH_MAX_QUEUED_FRAMES - 2, refused: false },
      { name: "at the cap", extra: SPEECH_MAX_QUEUED_FRAMES - 1, refused: true },
    ])("$name", async ({ extra, refused }) => {
      const { service, send, release } = await blocked();
      // the closing frame of the phrase is in the transcription and counts as queued
      for (let seq = 8; seq < 8 + extra; seq += 1) {
        send(seq);
      }
      if (refused) {
        expect(() => send(8 + extra)).toThrow(expect.objectContaining({ code: AiErrorCode.SpeechBackpressure }));
        // the refusal is not a failure and does not move the seq: the same frame is taken after a drain
        expect(service.phase).toBe(SessionPhase.Listening);
      } else {
        expect(send(8 + extra).acceptedSeq).toBe(8 + extra);
      }
      release();
      service.close();
    });

    test("the queue drains and the refused frame is then accepted with the same seq", async () => {
      const { service, send, release, logs } = await blocked();
      let seq = 8;
      for (; service.queued < SPEECH_MAX_QUEUED_FRAMES; seq += 1) {
        send(seq);
      }
      expect(() => send(seq)).toThrow(expect.objectContaining({ code: AiErrorCode.SpeechBackpressure }));
      expect(() => send(seq)).toThrow(expect.objectContaining({ code: AiErrorCode.SpeechBackpressure }));
      expect(logs.filter((line) => line.includes("queue full"))).toHaveLength(1);
      release();
      for (let guard = 0; guard < 100 && service.queued > 0; guard += 1) {
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
      expect(service.queued).toBe(0);
      expect(send(seq).acceptedSeq).toBe(seq);
      service.close();
    });

    test("stop while frames are queued waits for them, then flushes and sends final", async () => {
      const { service, started, send, release } = await blocked();
      send(8);
      send(9);
      const stopping = service.stop({ ...started });
      release();
      await stopping;
      expect((await collect(service, started.sessionId)).map((event) => event.kind)).toEqual([SpeechEventKind.Phrase, SpeechEventKind.Final, SpeechEventKind.Ended]);
    });

    test("cancel while frames are queued discards them: no phrase, only ended", async () => {
      const { service, started, send, release } = await blocked();
      send(8);
      await service.stop({ ...started, cancel: true });
      release();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect((await collect(service, started.sessionId)).map((event) => event.kind)).toEqual([SpeechEventKind.Ended]);
      expect(service.queued).toBe(0);
    });

    test("a stale run is refused as unknown", async () => {
      const { service, started, release } = await blocked();
      expect(() => service.audio({ sessionId: started.sessionId, run: 99, seq: 8, pcmB64: quiet })).toThrow(expect.objectContaining({ code: AiErrorCode.SpeechSessionNotFound }));
      release();
      service.close();
    });
  });

  test("a failure is logged with its code, model, phase and times, and no text", async () => {
    const logs: string[] = [];
    let now = 1000;
    const service = new SpeechService({ transcribe: async () => { now += 4000; throw new SpeechError(AiErrorCode.SpeechEngineFailed, "load failed"); }, log: (line) => logs.push(line), now: () => now });
    const started = service.start({ run: 1, model: "local:parakeet-tdt-v3" });
    await feed(service, started, "SS......");
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain("code=\"speech_engine_failed\"");
    expect(logs[0]).toContain("phase=\"transcribe\"");
    expect(logs[0]).toContain("model=\"local:parakeet-tdt-v3\"");
    expect(logs[0]).toContain("first_call=true");
    expect(logs[0]).toContain("call_ms=4000");
  });

  test("follow of an unknown session refuses at once", () => {
    expect(() => setup().service.follow({ sessionId: "nope" })).toThrow(expect.objectContaining({ code: AiErrorCode.SpeechSessionNotFound }));
  });
});

// Through a real host: the phrase is one transcribeWire call to the `local` provider, whose engine is a fake.

const CONFIG = join(import.meta.dir, "..", "..", "config");
const dirs: string[] = [];
const hosts: IHost[] = [];
const caller = {} as never;

async function open(transcriber: LocalTranscriber): Promise<IHost> {
  const dir = mkdtempSync(join(tmpdir(), "host-speech-svc-"));
  dirs.push(dir);
  const host = await createHost({
    plugins: [
      { id: "clock", module: "@agent-harness/plugin-clock/Manual", options: { start: "2031-05-06T07:08:09Z" } },
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
      { id: "models", module: "@agent-harness/plugin-models/Catalogue", options: { labs: join(CONFIG, "model_labs.yaml"), providers: join(CONFIG, "model_providers.yaml"), user: join(dir, "models.user.yaml") } },
      { id: "local", module: "@agent-harness/plugin-providers/Local" },
    ] as never,
    localTranscriber: transcriber,
    speech: { dataDir: dir },
  });
  hosts.push(host);
  return host;
}

afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.dispose()));
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // a file the OS still holds is a temp file: left for it
    }
  }
});

const engine = (text: string): LocalTranscriber => ({ availability: () => ({ available: true }), transcribe: async () => text });

describe("dictation through the host", () => {
  setDefaultTimeout(60_000);
  test("a phrase through the fake engine gives phrase and final events", async () => {
    const host = await open(engine("spoken text"));
    const started = host.speechStart({ caller, run: 7 });
    let seq = 0;
    for (const symbol of "SS......") {
      host.speechAudio({ caller, sessionId: started.sessionId, run: 7, seq: seq++, pcmB64: symbol === "S" ? loud : quiet });
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    await host.speechStop({ caller, sessionId: started.sessionId, run: 7 });
    const events: SpeechEvent[] = [];
    for await (const item of host.speechFollow({ caller, sessionId: started.sessionId })) {
      events.push(item.event);
    }
    expect(events).toEqual([
      { kind: SpeechEventKind.Phrase, run: 7, text: "spoken text" },
      { kind: SpeechEventKind.Final, run: 7, text: "spoken text" },
      { kind: SpeechEventKind.Ended, run: 7 },
    ]);
  });

  test("a local engine that says no refuses the start", async () => {
    const host = await open({ availability: () => ({ available: false, reason: "no engine here" }), transcribe: async () => "" });
    expect(() => host.speechStart({ caller })).toThrow(expect.objectContaining({ code: AiErrorCode.SpeechModelMissing }));
  });

  test("consent: local starts, a remote address is refused until granted, and again after revoke", async () => {
    const host = await open(engine(""));
    const remote = "openai:whisper-1";
    const start = (model: string) => (): unknown => host.speechStart({ caller, model });
    const open1 = host.speechStart({ caller, run: 1 });
    void host.speechStop({ caller, ...open1, cancel: true });
    expect(start(remote)).toThrow(expect.objectContaining({ code: AiErrorCode.SpeechConsentRequired }));
    expect(host.speechStatus({ caller, model: remote }).destination).toEqual({ state: "remote_needs_consent", model: remote });
    expect(host.speechConsent({ caller, model: remote, granted: true })).toEqual({ model: remote, granted: true });
    expect(host.speechStatus({ caller, model: remote }).destination.state).toBe("remote");
    const granted = host.speechStart({ caller, model: remote, run: 2 });
    await host.speechStop({ caller, sessionId: granted.sessionId, run: 2, cancel: true });
    host.speechConsent({ caller, model: remote, granted: false });
    expect(start(remote)).toThrow(expect.objectContaining({ code: AiErrorCode.SpeechConsentRequired }));
  });

  test("an empty address for consent is invalid; a local one answers granted", async () => {
    const host = await open(engine(""));
    expect(() => host.speechConsent({ caller, model: " ", granted: true })).toThrow(expect.objectContaining({ code: AiErrorCode.InvalidInput }));
    expect(host.speechConsent({ caller, model: DEFAULT_DICTATION_MODEL, granted: false })).toEqual({ model: DEFAULT_DICTATION_MODEL, granted: true });
  });
});
