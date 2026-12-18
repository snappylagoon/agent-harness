import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { SpeechDestination, SpeechEventKind, SpeechModelState } from "@agent-harness/core";
import { DEFAULT_DICTATION_MODEL, SPEECH_FRAME_BYTES } from "@agent-harness/core/Speech";
import type { LocalTranscriber } from "@agent-harness/core/LocalTranscriber";
import { bytesToBase64 } from "@agent-harness/core/Wav";
import { ModelLibrary, PARAKEET_TDT_V3 } from "@agent-harness/host";
import { HARNESS_PREFIX, METHODS } from "@agent-harness/protocol";

import { Frames, call, cleanup, startServer } from "./Support";
import type { Running } from "./Support";

// The speech methods over a real server with a fake engine port and no network: the REST routes, the socket-only audio, the follow stream,
// a whole session and the consent refusal. The service, the cutter and the consent store have their own tests in tests/host/Speech*.test.ts.

const S = `${HARNESS_PREFIX}/speech`;
const CONFIG = join(import.meta.dir, "..", "..", "config");
const temp = mkdtempSync(join(tmpdir(), "api-speech-"));
const noFetch = (async () => {
  throw new Error("no network in this test");
}) as unknown as typeof fetch;

/** A tiny pinned model whose file is already in place, so the model is ready with no download. */
const READY = { ...PARAKEET_TDT_V3, fileName: "ready.gguf", revision: "r1", sizeBytes: 4 };
const frame = (level: number): string => bytesToBase64(new Uint8Array(new Int16Array(SPEECH_FRAME_BYTES / 2).fill(level).buffer));

/** The engine port as the real one reports: not available while the model is missing, and when the device has no engine. */
const engine = (available: boolean, models: ModelLibrary): LocalTranscriber => ({
  availability: () => (!available ? { available: false, reason: "no engine for this device" } : models.modelPath(READY.id) === null ? { available: false, reason: "the model is not downloaded" } : { available: true }),
  transcribe: async () => "hello",
});

async function open(name: string, available: boolean, ready: boolean): Promise<Running> {
  const dataDir = join(temp, name);
  mkdirSync(join(dataDir, "speech", "models", READY.revision), { recursive: true });
  if (ready) {
    writeFileSync(join(dataDir, "speech", "models", READY.revision, READY.fileName), "gguf");
  }
  const models = new ModelLibrary({ dataDir, fetch: noFetch, entries: [READY] });
  const slash = dataDir.replaceAll("\\", "/");
  return await startServer({
    plugins: [
      { id: "clock", module: "@agent-harness/plugin-clock/System" },
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${slash}/api.db` } },
      { id: "models", module: "@agent-harness/plugin-models/Catalogue", options: { labs: join(CONFIG, "model_labs.yaml"), providers: join(CONFIG, "model_providers.yaml"), user: join(dataDir, "models.user.yaml") } },
      { id: "local", module: "@agent-harness/plugin-providers/Local" },
    ] as never,
    localTranscriber: engine(available, models),
    speech: { models, dataDir },
  });
}

let ready: Running;
let missing: Running;
let noEngine: Running;

beforeAll(async () => {
  ready = await open("ready", true, true);
  missing = await open("missing", true, false);
  noEngine = await open("none", false, true);
}, 60_000);

afterAll(async () => {
  await cleanup();
  try {
    rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {
    // a database file the OS still holds is a temp file: left for it
  }
});

describe("speech over REST", () => {
  test("status answers the schema: the destination is local, the model state is where the world has it", async () => {
    const ran = await call(missing, "GET", S);
    expect(ran.status).toBe(200);
    expect(ran.json.data).toMatchObject({ availability: { available: false }, model_state: { state: SpeechModelState.NotDownloaded }, destination: { state: SpeechDestination.Local, model: DEFAULT_DICTATION_MODEL } });
    expect(METHODS["speech.status"].result.safeParse(ran.json.data).success).toBe(true);
  });

  test.each([
    { name: "a remote address with no consent", query: "?model=openai:whisper-1", state: SpeechDestination.RemoteNeedsConsent },
    { name: "a local address", query: "?model=local:parakeet-tdt-v3", state: SpeechDestination.Local },
  ])("status for $name says where the audio goes", async ({ query, state }) => {
    expect((await call(missing, "GET", `${S}${query}`)).json.data.destination.state).toBe(state);
  });

  test("status lists the library's models with their state and every row answers the schema", async () => {
    const ran = await call(ready, "GET", S);
    expect(ran.json.data.models).toHaveLength(1);
    expect(ran.json.data.models[0]).toMatchObject({ id: "parakeet-tdt-v3", quality: "good", recommended: true, status: { state: SpeechModelState.Ready, reason: null } });
    expect(ran.json.data.backend).toEqual({ use_gpu: false, active: null, gpu_fallback: null });
    expect(METHODS["speech.status"].result.safeParse(ran.json.data).success).toBe(true);
  });

  test("model_remove deletes the file: the model is not downloaded after, and an unknown id is refused", async () => {
    const own = await open("removable", true, true);
    const body = {};
    expect((await call(own, "POST", `${S}/models/parakeet-tdt-v3/remove`, { body })).json.data).toEqual({ state: SpeechModelState.NotDownloaded, percent: null, error: null, reason: null });
    expect((await call(own, "GET", S)).json.data.models[0].status.state).toBe(SpeechModelState.NotDownloaded);
    expect((await call(own, "POST", `${S}/models/nope/remove`, { body })).json.error.code).toBe("invalid_input");
    expect((await call(own, "POST", `${S}/download`, { body: { consent: true, model_id: "nope" } })).json.error.code).toBe("invalid_input");
  });

  test("status on a device with no engine says why", async () => {
    expect((await call(noEngine, "GET", S)).json.data.availability).toMatchObject({ available: false, reason: "no engine for this device" });
  });

  test.each([
    { name: "download without consent", path: `${S}/download`, body: {}, status: 400, code: "invalid_params" },
    { name: "download with consent=false", path: `${S}/download`, body: { consent: false }, status: 400, code: "invalid_params" },
    { name: "start with the model missing", path: `${S}/sessions`, body: { run: 1 }, status: 422, code: "speech_model_missing", on: "missing" },
    { name: "start with an unknown early mode", path: `${S}/sessions`, body: { run: 1, early: "always" }, status: 400, code: "invalid_params" },
    { name: "start with no engine", path: `${S}/sessions`, body: { run: 1 }, status: 503, code: "speech_not_available", on: "none" },
    { name: "stop of an unknown session", path: `${S}/sessions/nope/stop`, body: { run: 1 }, status: 404, code: "speech_session_not_found" },
    { name: "consent with an empty address", path: `${S}/consent`, body: { model: "", granted: true }, status: 400, code: "invalid_params" },
  ])("$name is $code", async ({ path, body, status, code, on }) => {
    const ran = await call(({ missing, none: noEngine } as Record<string, Running>)[on ?? ""] ?? ready, "POST", path, { body });
    expect([ran.status, ran.json.error.code]).toEqual([status, code]);
  });

  test("a token without speech:read cannot read the status", async () => {
    const ran = await call(ready, "GET", S, { token: "agha_reader_secret" });
    expect([ran.status, ran.json.error.code]).toEqual([403, "forbidden_scope"]);
  });

  test("a remote address is refused until the person consents, then it starts", async () => {
    const body = { model: "openai:whisper-1", run: 1 };
    expect((await call(ready, "POST", `${S}/sessions`, { body })).json.error.code).toBe("speech_consent_required");
    expect((await call(ready, "POST", `${S}/consent`, { body: { model: body.model, granted: true } })).json.data).toEqual({ model: body.model, granted: true });
    const started = await call(ready, "POST", `${S}/sessions`, { body });
    expect(started.status).toBe(200);
    expect((await call(ready, "POST", `${S}/sessions/${started.json.data.session_id}/stop`, { body: { run: 1, cancel: true } })).json.data).toEqual({ stopped: true });
  });
});

describe("speech over the socket", () => {
  test.each([
    { method: "speech.audio", params: { session_id: "nope", run: 1, seq: 0, pcm_b64: "AAAA" } },
    { method: "speech.follow", params: { session_id: "nope" } },
  ])("$method of an unknown session is speech_session_not_found", async ({ method, params }) => {
    const frames = await Frames.open(ready.url);
    expect((await frames.hello("agha_ann_secret")).ctl).toBe("auth.ok");
    frames.send({ id: 1, method, params });
    expect(await frames.next()).toMatchObject({ id: 1, error: { code: "speech_session_not_found" } });
    frames.socket.close();
  });

  test("the vocabulary of the session (heard_as) reaches the final text, through the REST names", async () => {
    const started = (await call(ready, "POST", `${S}/sessions`, { body: { run: 3, remove_fillers: true, vocabulary: [{ term: "Hallo", heard_as: "hello" }] } })).json.data;
    const frames = await Frames.open(ready.url);
    await frames.hello("agha_ann_secret");
    frames.send({ id: 1, method: "speech.follow", params: { session_id: started.session_id } });
    const seen: any[] = [];
    for (const [seq, level] of [...Array(3).fill(6500), ...Array(8).fill(0)].entries()) {
      frames.send({ id: 100 + seq, method: "speech.audio", params: { session_id: started.session_id, run: 3, seq, pcm_b64: frame(level) } });
      seen.push(...(await frames.until((got) => got.id === 100 + seq)));
    }
    await call(ready, "POST", `${S}/sessions/${started.session_id}/stop`, { body: { run: 3 } });
    seen.push(...(await frames.until((got) => got.event?.kind === SpeechEventKind.Ended)));
    frames.socket.close();
    expect(seen.filter((got) => got.event?.kind === SpeechEventKind.Final).map((got) => got.event.text)).toEqual(["Hallo"]);
  });

  test("speech.audio is not a REST route", async () => {
    expect((await call(ready, "POST", `${S}/audio`, { body: {} })).status).toBe(404);
  });

  test("a loud signal then silence is one phrase; stop ends with final and ended, each carrying the run", async () => {
    const started = (await call(ready, "POST", `${S}/sessions`, { body: { run: 7 } })).json.data;
    const frames = await Frames.open(ready.url);
    await frames.hello("agha_ann_secret");
    frames.send({ id: 1, method: "speech.follow", params: { session_id: started.session_id } });
    const seen: any[] = [];
    const pattern = [...Array(3).fill(6500), ...Array(8).fill(0)];
    for (const [seq, level] of pattern.entries()) {
      frames.send({ id: 100 + seq, method: "speech.audio", params: { session_id: started.session_id, run: 7, seq, pcm_b64: frame(level) } });
      seen.push(...(await frames.until((got) => got.id === 100 + seq)));
    }
    await call(ready, "POST", `${S}/sessions/${started.session_id}/stop`, { body: { run: 7 } });
    seen.push(...(await frames.until((got) => got.event?.kind === SpeechEventKind.Ended)));
    frames.socket.close();
    const events = seen.filter((got) => got.event !== undefined).map((got) => got.event);
    expect(events).toEqual([
      { kind: SpeechEventKind.Phrase, run: 7, text: "hello" },
      { kind: SpeechEventKind.Final, run: 7, text: "hello" },
      { kind: SpeechEventKind.Ended, run: 7 },
    ]);
  });
});
