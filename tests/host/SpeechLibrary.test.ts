import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { DEFAULT_LOCAL_SPEECH_MODEL_ID, SpeechModelState } from "@agent-harness/core/Speech";
import { DriverTranscriber, FakeEngine, FakeEngineDriver } from "@agent-harness/host";
import { PARAKEET_TDT_V3, WHISPER_TINY } from "@agent-harness/host/speech/Catalogue";
import type { ModelEntry } from "@agent-harness/host/speech/Catalogue";
import { ModelLibrary } from "@agent-harness/host/speech/ModelLibrary";
import { SpeechState, hostSpeechDownload, hostSpeechDownloadCancel, hostSpeechModelRemove, hostSpeechStatus } from "@agent-harness/host/methods/Speech";

// One download machine per model: independent downloads, per-model cancel and remove, the status list, and the id errors. No network: a fetch per model.

const bodyOf = (text: string): Uint8Array<ArrayBuffer> => new TextEncoder().encode(text);
const tiny = (entry: ModelEntry, body: Uint8Array<ArrayBuffer>): ModelEntry => ({ ...entry, url: `https://example.test/${entry.id}.gguf`, sizeBytes: body.length, sha256: createHash("sha256").update(body).digest("hex") });
const A = bodyOf("model a bytes");
const B = bodyOf("model b is a bit longer");
const ENTRY_A = tiny(WHISPER_TINY, A);
const ENTRY_B = tiny(PARAKEET_TDT_V3, B);
const CALLER = { caller: {} as never };

/** A fetch per url: a body that answers at once, or one that waits for an abort (a download that never ends by itself). */
function fetchOf(bodies: Record<string, Uint8Array<ArrayBuffer> | "hang">): typeof fetch {
  return ((url: string, init?: RequestInit) => {
    const body = bodies[url.replace("https://example.test/", "").replace(".gguf", "")];
    if (body === "hang" || body === undefined) {
      return new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))));
    }
    return Promise.resolve(new Response(body));
  }) as unknown as typeof fetch;
}

describe("the model library", () => {
  const dirs: string[] = [];
  const dataDir = (): string => {
    const dir = mkdtempSync(join(tmpdir(), "speech-library-"));
    dirs.push(dir);
    return dir;
  };
  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  const open = (bodies: Record<string, Uint8Array<ArrayBuffer> | "hang">, dir = dataDir()) => {
    const library = new ModelLibrary({ dataDir: dir, entries: [ENTRY_A, ENTRY_B], fetch: fetchOf(bodies) });
    const control = new DriverTranscriber(new FakeEngineDriver(new FakeEngine()), (id) => library.modelPath(id));
    const state = new SpeechState({ models: library, engine: control }, { transcriber: control, transcribe: async () => "" });
    return { library, state, control, dir };
  };

  test("two downloads run side by side and each ends ready on its own file", async () => {
    const { library } = open({ "whisper-tiny": A, "parakeet-tdt-v3": B });
    library.get("whisper-tiny").download(true);
    library.get("parakeet-tdt-v3").download(true);
    await library.idle();
    expect(library.list().map((manager) => manager.status().state)).toEqual([SpeechModelState.Ready, SpeechModelState.Ready]);
    expect(library.modelPath("whisper-tiny")).not.toBe(library.modelPath("parakeet-tdt-v3"));
  });

  test("cancelling one download leaves the other running", async () => {
    const { library } = open({ "whisper-tiny": "hang", "parakeet-tdt-v3": B });
    library.get("whisper-tiny").download(true);
    library.get("parakeet-tdt-v3").download(true);
    library.get("whisper-tiny").cancel();
    await library.idle();
    expect(library.get("whisper-tiny").status().state).toBe(SpeechModelState.NotDownloaded);
    expect(library.get("parakeet-tdt-v3").status().state).toBe(SpeechModelState.Ready);
  });

  test("a failure of one model does not touch the other, and its reason is on the status", async () => {
    const { library } = open({ "whisper-tiny": bodyOf("wrong bytes!"), "parakeet-tdt-v3": B });
    library.get("whisper-tiny").download(true);
    library.get("parakeet-tdt-v3").download(true);
    await library.idle();
    expect(library.get("whisper-tiny").status()).toEqual({ state: SpeechModelState.Failed, percent: null, error: AiErrorCode.SpeechDownloadFailed, reason: "checksum" });
    expect(library.get("parakeet-tdt-v3").status().state).toBe(SpeechModelState.Ready);
  });

  test("an unknown id is invalid_input", () => {
    expect(() => open({}).library.get("nope")).toThrow(expect.objectContaining({ code: AiErrorCode.InvalidInput }));
  });

  test("a new library finds the verified files of the first", async () => {
    const first = open({ "whisper-tiny": A, "parakeet-tdt-v3": B });
    first.library.get("parakeet-tdt-v3").download(true);
    await first.library.idle();
    const second = open({}, first.dir);
    expect(second.library.list().map((manager) => manager.status().state)).toEqual([SpeechModelState.NotDownloaded, SpeechModelState.Ready]);
  });
});

describe("the methods over the library", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  const open = () => {
    const dir = mkdtempSync(join(tmpdir(), "speech-methods-"));
    dirs.push(dir);
    const library = new ModelLibrary({ dataDir: dir, entries: [ENTRY_A, ENTRY_B], fetch: fetchOf({ "whisper-tiny": A, "parakeet-tdt-v3": B }) });
    const engine = new FakeEngine();
    const control = new DriverTranscriber(new FakeEngineDriver(engine), (id) => library.modelPath(id));
    return { library, engine, control, state: new SpeechState({ models: library, engine: control }, { transcriber: control, transcribe: async () => "" }) };
  };

  test("status lists every model with its state, and the asked address picks `model`", async () => {
    const { state, library } = open();
    hostSpeechDownload(state, { ...CALLER, consent: true, modelId: "parakeet-tdt-v3" });
    await library.idle();
    const view = hostSpeechStatus(state, { ...CALLER, model: "local:parakeet-tdt-v3" });
    expect(view.models.map((model) => [model.id, model.status.state])).toEqual([["whisper-tiny", SpeechModelState.NotDownloaded], ["parakeet-tdt-v3", SpeechModelState.Ready]]);
    expect(view.model.id).toBe("parakeet-tdt-v3");
    expect(view.modelState.state).toBe(SpeechModelState.Ready);
    expect(view.availability.available).toBe(true);
    expect(view.backend).toEqual({ useGpu: false, active: null, gpuFallback: null });
    expect(hostSpeechStatus(state, CALLER).model.id).toBe(DEFAULT_LOCAL_SPEECH_MODEL_ID);
    expect(hostSpeechStatus(state, { ...CALLER, model: "openai:whisper-1" }).model.id).toBe(DEFAULT_LOCAL_SPEECH_MODEL_ID);
    expect(hostSpeechStatus(state, { ...CALLER, model: "local:whisper-tiny" }).model.id).toBe("whisper-tiny");
  });

  test.each([
    { name: "download without consent", run: (state: SpeechState) => hostSpeechDownload(state, { ...CALLER, consent: false, modelId: "whisper-tiny" }), code: AiErrorCode.SpeechConsentRequired },
    { name: "download of an unknown model", run: (state: SpeechState) => hostSpeechDownload(state, { ...CALLER, consent: true, modelId: "nope" }), code: AiErrorCode.InvalidInput },
    { name: "cancel of an unknown model", run: (state: SpeechState) => hostSpeechDownloadCancel(state, { ...CALLER, modelId: "nope" }), code: AiErrorCode.InvalidInput },
  ])("$name is refused", ({ run, code }) => {
    expect(() => run(open().state)).toThrow(expect.objectContaining({ code }));
  });

  test("a download with no engine on the device is speech_not_available", () => {
    const dir = mkdtempSync(join(tmpdir(), "speech-methods-"));
    dirs.push(dir);
    const library = new ModelLibrary({ dataDir: dir, entries: [ENTRY_B] });
    const control = new DriverTranscriber(new FakeEngineDriver(new FakeEngine(), { available: false, reason: "no engine here" }), (id) => library.modelPath(id));
    const state = new SpeechState({ models: library, engine: control }, { transcriber: control, transcribe: async () => "" });
    expect(() => hostSpeechDownload(state, { ...CALLER, consent: true })).toThrow(expect.objectContaining({ code: AiErrorCode.SpeechNotAvailable }));
    expect(hostSpeechStatus(state, CALLER).availability).toMatchObject({ available: false, reason: "no engine here" });
  });

  test("remove deletes the file of a ready model only, and lets the engine go first", async () => {
    const { state, library, engine, control } = open();
    hostSpeechDownload(state, { ...CALLER, consent: true, modelId: "whisper-tiny" });
    hostSpeechDownload(state, { ...CALLER, consent: true, modelId: "parakeet-tdt-v3" });
    await library.idle();
    await control.transcribe(new Float32Array(10), null, undefined, { model: "whisper-tiny" });
    const file = library.modelPath("whisper-tiny")!;
    expect((await hostSpeechModelRemove(state, { ...CALLER, modelId: "whisper-tiny" })).state).toBe(SpeechModelState.NotDownloaded);
    expect(existsSync(file)).toBe(false);
    expect(engine.unloads).toBe(1);
    expect(library.get("parakeet-tdt-v3").status().state).toBe(SpeechModelState.Ready);
    expect((await hostSpeechModelRemove(state, { ...CALLER, modelId: "whisper-tiny" })).state).toBe(SpeechModelState.NotDownloaded);
    await expect(hostSpeechModelRemove(state, { ...CALLER, modelId: "nope" })).rejects.toMatchObject({ code: AiErrorCode.InvalidInput });
  });

  test("remove of a model that is downloading cancels it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "speech-methods-"));
    dirs.push(dir);
    const library = new ModelLibrary({ dataDir: dir, entries: [ENTRY_B], fetch: fetchOf({ "parakeet-tdt-v3": "hang" }) });
    const control = new DriverTranscriber(new FakeEngineDriver(new FakeEngine()), (id) => library.modelPath(id));
    const state = new SpeechState({ models: library, engine: control }, { transcriber: control, transcribe: async () => "" });
    hostSpeechDownload(state, { ...CALLER, consent: true });
    expect((await hostSpeechModelRemove(state, { ...CALLER, modelId: "parakeet-tdt-v3" })).state).toBe(SpeechModelState.NotDownloaded);
    await library.idle();
    expect(library.get("parakeet-tdt-v3").status().state).toBe(SpeechModelState.NotDownloaded);
  });
});
