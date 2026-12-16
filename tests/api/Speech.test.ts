import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { FakeEngineDriver } from "@agent-harness/host";
import { SpeechModelState } from "@agent-harness/core";
import { HARNESS_PREFIX, METHODS } from "@agent-harness/protocol";

import { Frames, call, cleanup, startServer } from "./Support";
import type { Running } from "./Support";

// The speech methods over a real server with a fake engine and no network: the REST routes, the socket-only audio, the follow stream and the
// refusals. The engine, model and session rules are in tests/host/Speech*.test.ts.

const S = `${HARNESS_PREFIX}/speech`;
const temp = mkdtempSync(join(tmpdir(), "api-speech-"));
const noFetch = (async () => {
  throw new Error("no network in this test");
}) as unknown as typeof fetch;

const start = (engine: FakeEngineDriver) => startServer({ speech: { engine, dataDir: temp, fetch: noFetch } });
let available: Running;
let missing: Running;

beforeAll(async () => {
  available = await start(new FakeEngineDriver());
  missing = await start(new FakeEngineDriver(undefined, { available: false, reason: "no engine for this device" }));
}, 60_000);

afterAll(async () => {
  await cleanup();
  rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});


describe("speech over REST", () => {
  test("status answers the schema: the model is not downloaded, the engine is the fake", async () => {
    const ran = await call(available, "GET", S);
    expect(ran.status).toBe(200);
    expect(ran.json.data).toMatchObject({ engine: "fake", availability: { available: true, reason: null }, model_state: { state: "not_downloaded", percent: null, error: null } });
    expect(Object.values(SpeechModelState)).toContain(ran.json.data.model_state.state);
    expect(METHODS["speech.status"].result.safeParse(ran.json.data).success).toBe(true);
  });

  test("status on a device with no engine says why", async () => {
    expect((await call(missing, "GET", S)).json.data.availability).toMatchObject({ available: false, reason: "no engine for this device" });
  });

  test.each([
    { name: "download without consent", verb: "POST", path: `${S}/download`, body: {}, status: 400, code: "invalid_params" },
    { name: "download with consent=false", verb: "POST", path: `${S}/download`, body: { consent: false }, status: 400, code: "invalid_params" },
    { name: "download on a device with no engine", verb: "POST", path: `${S}/download`, body: { consent: true }, status: 503, code: "speech_not_available", on: "missing" },
    { name: "cancel on a device with no engine", verb: "POST", path: `${S}/download/cancel`, body: {}, status: 503, code: "speech_not_available", on: "missing" },
    { name: "stop of an unknown session", verb: "POST", path: `${S}/sessions/nope/stop`, body: { run: 1 }, status: 404, code: "speech_session_not_found" },
  ])("$name is $code", async ({ verb, path, body, status, code, on }) => {
    const ran = await call(on === "missing" ? missing : available, verb, path, { body });
    expect(ran.status).toBe(status);
    expect(ran.json.error.code).toBe(code);
  });

  test("start is refused while the model is missing", async () => {
    expect((await call(available, "POST", `${S}/sessions`, { body: { run: 1 } })).json.error.code).toBe("speech_model_missing");
  });

  test("a token without speech:read cannot read the status", async () => {
    const ran = await call(available, "GET", S, { token: "agha_reader_secret" });
    expect([ran.status, ran.json.error.code]).toEqual([403, "forbidden_scope"]);
  });

  test("download_cancel answers the model state", async () => {
    expect((await call(available, "POST", `${S}/download/cancel`, { body: {} })).json.data).toMatchObject({ state: "not_downloaded" });
  });
});

describe("speech over the socket", () => {
  test.each([
    { method: "speech.audio", params: { session_id: "nope", run: 1, seq: 0, pcm_b64: "AAAA" } },
    { method: "speech.follow", params: { session_id: "nope" } },
  ])("$method of an unknown session is speech_session_not_found", async ({ method, params }) => {
    const frames = await Frames.open(available.url);
    expect((await frames.hello("agha_ann_secret")).ctl).toBe("auth.ok");
    frames.send({ id: 1, method, params });
    expect(await frames.next()).toMatchObject({ id: 1, error: { code: "speech_session_not_found" } });
    frames.socket.close();
  });

  test("speech.audio is not a REST route", async () => {
    expect((await call(available, "POST", `${S}/audio`, { body: {} })).status).toBe(404);
  });
});
