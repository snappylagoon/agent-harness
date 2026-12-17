import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { SpeechEarly, SpeechEventKind, SpeechVad } from "@agent-harness/core/Speech";
import { bytesToBase64 } from "@agent-harness/core/Wav";
import { DriverTranscriber, FakeEngine, FakeEngineDriver } from "@agent-harness/host";
import { SPEECH_FRAME_BYTES } from "@agent-harness/host/speech/Destination";
import { ModelLibrary } from "@agent-harness/host/speech/ModelLibrary";
import { SpeechService } from "@agent-harness/host/speech/SpeechService";
import type { SpeechEvent } from "@agent-harness/host/speech/SpeechService";
import { SpeechState, hostSpeechStart, transcribeWith } from "@agent-harness/host/methods/Speech";
import { METHOD_LIST } from "@agent-harness/protocol/methods/index";
import { WHISPER_TINY } from "@agent-harness/host/speech/Catalogue";

// The session options of `speech.start`: the cleanup of every phrase and of the final text, the hints for the engine, the engine settings and the refusals.

const loud = bytesToBase64(new Uint8Array(new Int16Array(SPEECH_FRAME_BYTES / 2).fill(6500).buffer));
const CALLER = { caller: {} as never };

async function dictate(options: Parameters<SpeechService["start"]>[0], heard: string[]): Promise<{ events: SpeechEvent[]; hints: (string | null | undefined)[] }> {
  const hints: (string | null | undefined)[] = [];
  const service = new SpeechService({
    transcribe: async (_wav, _language, _model, _signal, hint) => {
      hints.push(hint);
      return heard.shift() ?? "";
    },
  });
  const started = service.start(options);
  for (let seq = 0; seq < 2; seq += 1) {
    service.audio({ sessionId: started.sessionId, run: started.run, seq, pcmB64: loud });
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  await service.stop({ sessionId: started.sessionId, run: started.run });
  const events: SpeechEvent[] = [];
  for await (const item of service.follow({ sessionId: started.sessionId })) {
    events.push(item.event);
  }
  return { events, hints };
}

describe("the cleanup of a session", () => {
  test("each phrase and the final text are cleaned, and the hints are the terms without heard_as", async () => {
    const { events, hints } = await dictate(
      { run: 1, removeFillers: true, vocabulary: [{ term: "Kubernetes", heardAs: "cube er nets" }, { term: "Orca" }] },
      ["Um, we run cube er nets"],
    );
    expect(events.map((event) => ("text" in event ? [event.kind, event.text] : [event.kind]))).toEqual([
      [SpeechEventKind.Phrase, "We run Kubernetes"],
      [SpeechEventKind.Final, "We run Kubernetes"],
      [SpeechEventKind.Ended],
    ]);
    expect(hints).toEqual(["Orca"]);
  });

  test("without options the text is as heard and there are no hints", async () => {
    const { events, hints } = await dictate({ run: 1 }, ["um hello"]);
    expect(events[0]).toMatchObject({ kind: SpeechEventKind.Phrase, text: "um hello" });
    expect(hints).toEqual([null]);
  });

  test("a phrase that is only fillers is dropped, and the final is empty", async () => {
    const { events } = await dictate({ run: 1, removeFillers: true }, ["um, uh"]);
    expect(events.map((event) => event.kind)).toEqual([SpeechEventKind.Empty, SpeechEventKind.Ended]);
  });
});

describe("the hints on the wire of the local call", () => {
  const seen = (address: string, hints: string | null): unknown => {
    let request: unknown;
    void transcribeWith(async (call) => ((request = call), { result: { text: "x" } }), new Uint8Array(), "en", address, undefined, hints);
    return (request as { fields: unknown }).fields;
  };
  test.each([
    { name: "a local model gets them as the prompt field", address: "local:parakeet-tdt-v3", hints: "Orca", fields: { language: "en", prompt: "Orca" } },
    { name: "a remote model never gets them", address: "openai:whisper-1", hints: "Orca", fields: { language: "en" } },
    { name: "no hints, no field", address: "local:parakeet-tdt-v3", hints: null, fields: { language: "en" } },
  ])("$name", ({ address, hints, fields }) => {
    expect(seen(address, hints)).toEqual(fields);
  });
});

describe("hostSpeechStart", () => {
  const dirs: string[] = [];
  const open = () => {
    const dir = mkdtempSync(join(tmpdir(), "speech-options-"));
    dirs.push(dir);
    mkdirSync(join(dir, "speech", "models", WHISPER_TINY.revision), { recursive: true });
    writeFileSync(join(dir, "speech", "models", WHISPER_TINY.revision, WHISPER_TINY.fileName), "");
    const entry = { ...WHISPER_TINY, sizeBytes: 0 };
    const library = new ModelLibrary({ dataDir: dir, entries: [entry] });
    const control = new DriverTranscriber(new FakeEngineDriver(new FakeEngine()), (id) => library.modelPath(id));
    const state = new SpeechState({ models: library, engine: control }, { transcriber: control, transcribe: async () => "" });
    return { state, control };
  };
  const cleanup = (): void => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  test("the engine settings of a local session are the host's, the last value wins", () => {
    const { state, control } = open();
    hostSpeechStart(state, { ...CALLER, run: 1, useGpu: true, keepLoadedS: 60 });
    expect(control.backend().useGpu).toBe(true);
    state.service.close();
    hostSpeechStart(state, { ...CALLER, run: 2 });
    expect(control.backend().useGpu).toBe(false);
    cleanup();
  });

  test("a refused session changes no setting", () => {
    const { state, control } = open();
    hostSpeechStart(state, { ...CALLER, run: 1 });
    expect(() => hostSpeechStart(state, { ...CALLER, run: 2, useGpu: true })).toThrow(expect.objectContaining({ code: AiErrorCode.SpeechSessionBusy }));
    expect(control.backend().useGpu).toBe(false);
    cleanup();
  });

  test.each([
    { name: "keep_loaded_s above a day", options: { keepLoadedS: 86_401 } },
    { name: "keep_loaded_s negative", options: { keepLoadedS: -1 } },
    { name: "keep_loaded_s not whole", options: { keepLoadedS: 1.5 } },
    { name: "an empty term", options: { vocabulary: [{ term: " " }] } },
    { name: "a term of 101 characters", options: { vocabulary: [{ term: "x".repeat(101) }] } },
    { name: "201 entries", options: { vocabulary: Array.from({ length: 201 }, () => ({ term: "x" })) } },
  ])("$name is invalid_input", ({ options }) => {
    const { state } = open();
    expect(() => hostSpeechStart(state, { ...CALLER, run: 1, ...options })).toThrow(expect.objectContaining({ code: AiErrorCode.InvalidInput }));
    cleanup();
  });

  test.each([
    { name: "an unknown local model", model: "local:nope", code: AiErrorCode.InvalidInput },
    { name: "a catalogue model that is not in this library", model: "local:parakeet-tdt-v3", code: AiErrorCode.InvalidInput },
  ])("$name is refused", ({ model, code }) => {
    const { state } = open();
    expect(() => hostSpeechStart(state, { ...CALLER, run: 1, model })).toThrow(expect.objectContaining({ code }));
    cleanup();
  });
});

describe("the vad option on the wire", () => {
  const params = METHOD_LIST.find((one) => one.method === "speech.start")!.params;
  test.each([
    { name: "energy is accepted", vad: SpeechVad.Energy, ok: true },
    { name: "adaptive is accepted", vad: SpeechVad.Adaptive, ok: true },
    { name: "an unknown detector is refused", vad: "loudest", ok: false },
  ])("$name", ({ vad, ok }) => {
    expect(params.safeParse({ vad }).success).toBe(ok);
  });
});

describe("the early option on the wire", () => {
  const params = METHOD_LIST.find((one) => one.method === "speech.start")!.params;
  test.each([
    { name: "auto is accepted", early: SpeechEarly.Auto, ok: true },
    { name: "off is accepted", early: SpeechEarly.Off, ok: true },
    { name: "an unknown mode is refused", early: "always", ok: false },
  ])("$name", ({ early, ok }) => {
    expect(params.safeParse({ early }).success).toBe(ok);
  });
});
