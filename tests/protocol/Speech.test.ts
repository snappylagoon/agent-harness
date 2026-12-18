import { describe, expect, test } from "bun:test";

import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { SPEECH_ANY_LANGUAGE, SPEECH_BACKENDS, SPEECH_DESTINATIONS, SPEECH_DOWNLOAD_FAILURES, SPEECH_EVENT_KINDS, SPEECH_MODEL_STATES, SPEECH_QUALITIES, SPEECH_VADS, SPEECH_EARLIES, SpeechEarly, SpeechBackend, SpeechDestination, SpeechDownloadFailure, SpeechEventKind, SpeechModelState, SpeechQuality, SpeechVad } from "@agent-harness/core/Speech";
import { METHOD_LIST } from "@agent-harness/protocol/methods/index";
import { SpeechStreamEvent } from "@agent-harness/protocol/methods/Speech";
import type { HttpVerb } from "@agent-harness/protocol/Method";
import { Scope } from "@agent-harness/protocol/Scopes";
import { ERROR_TABLE } from "@agent-harness/protocol/wire/Errors";
import * as wire from "@agent-harness/protocol/wire/Speech";

test("the wire's any-language marker is the core's", () => {
  expect(wire.SPEECH_ANY_LANGUAGE).toBe(SPEECH_ANY_LANGUAGE);
});

const find = (name: string) => METHOD_LIST.find((one) => one.method === name)!;

test.each([
  ["model states", wire.SPEECH_MODEL_STATES, SpeechModelState, SPEECH_MODEL_STATES],
  ["event kinds", wire.SPEECH_EVENT_KINDS, SpeechEventKind, SPEECH_EVENT_KINDS],
  ["destinations", wire.SPEECH_DESTINATIONS, SpeechDestination, SPEECH_DESTINATIONS],
  ["qualities", wire.SPEECH_QUALITIES, SpeechQuality, SPEECH_QUALITIES],
  ["download failures", wire.SPEECH_DOWNLOAD_FAILURES, SpeechDownloadFailure, SPEECH_DOWNLOAD_FAILURES],
  ["backends", wire.SPEECH_BACKENDS, SpeechBackend, SPEECH_BACKENDS],
  ["detectors", wire.SPEECH_VADS, SpeechVad, SPEECH_VADS],
  ["early modes", wire.SPEECH_EARLIES, SpeechEarly, SPEECH_EARLIES],
])("the wire's %s are the core's", (_name, onWire, table, list) => {
  expect([...onWire].sort()).toEqual(Object.values(table).sort());
  expect([...list].sort()).toEqual(Object.values(table).sort());
});

describe("the methods", () => {
  test.each<[string, string, string, HttpVerb | undefined, string | undefined]>([
    ["speech.status", "rest+ws", Scope.SpeechRead, "GET", "/api/v1/harness/speech"],
    ["speech.download", "rest+ws", Scope.SpeechWrite, "POST", "/api/v1/harness/speech/download"],
    ["speech.download_cancel", "rest+ws", Scope.SpeechWrite, "POST", "/api/v1/harness/speech/download/cancel"],
    ["speech.model_remove", "rest+ws", Scope.SpeechWrite, "POST", "/api/v1/harness/speech/models/{model_id}/remove"],
    ["speech.consent", "rest+ws", Scope.SpeechWrite, "POST", "/api/v1/harness/speech/consent"],
    ["speech.start", "rest+ws", Scope.SpeechWrite, "POST", "/api/v1/harness/speech/sessions"],
    ["speech.stop", "rest+ws", Scope.SpeechWrite, "POST", "/api/v1/harness/speech/sessions/{session_id}/stop"],
    ["speech.audio", "ws", Scope.SpeechWrite, undefined, undefined],
    ["speech.follow", "ws", Scope.SpeechWrite, undefined, undefined],
  ])("%s is %s under %s", (name, transport, scope, verb, route) => {
    const method = find(name);
    expect(method).toMatchObject({ transport, scope });
    expect(method.rest?.verb).toBe(verb);
    expect(method.rest?.route).toBe(route);
  });

  test("the family has 9 methods and every error code is in the error table", () => {
    const own = METHOD_LIST.filter((one) => one.method.startsWith("speech."));
    expect(own).toHaveLength(9);
    for (const method of own) {
      for (const code of method.errors) {
        expect(ERROR_TABLE[code]).toBeDefined();
      }
    }
  });

  test.each([
    ["speech_not_available", 503, AiErrorCode.SpeechNotAvailable],
    ["speech_consent_required", 422, AiErrorCode.SpeechConsentRequired],
    ["speech_model_missing", 422, AiErrorCode.SpeechModelMissing],
    ["speech_engine_failed", 502, AiErrorCode.SpeechEngineFailed],
    ["speech_session_busy", 409, AiErrorCode.SpeechSessionBusy],
    ["speech_session_not_found", 404, AiErrorCode.SpeechSessionNotFound],
    ["speech_download_failed", 502, AiErrorCode.SpeechDownloadFailed],
  ])("%s is a core code with status %p", (code, status, core) => {
    expect<string>(core).toBe(code);
    expect(ERROR_TABLE[code]?.status).toBe(status);
  });
});

describe("the params", () => {
  const accepts = (name: string, params: unknown): boolean => find(name).params.safeParse(params).success;

  test.each([
    ["speech.status", {}, true],
    ["speech.status", { model: "local:whisper-tiny" }, true],
    ["speech.status", { model: "" }, false],
    ["speech.status", { nope: 1 }, false],
    ["speech.consent", { model: "openai:whisper-1", granted: true }, true],
    ["speech.consent", { model: "", granted: true }, false],
    ["speech.consent", { model: "openai:whisper-1" }, false],
    ["speech.download", { consent: true }, true],
    ["speech.download", { consent: true, model_id: "m" }, true],
    ["speech.download", { consent: false }, false],
    ["speech.download", {}, false],
    ["speech.download", { consent: true, nope: 1 }, false],
    ["speech.download_cancel", {}, true],
    ["speech.download_cancel", { nope: 1 }, false],
    ["speech.download_cancel", { model_id: "parakeet-tdt-v3" }, true],
    ["speech.model_remove", { model_id: "parakeet-tdt-v3" }, true],
    ["speech.model_remove", {}, false],
    ["speech.model_remove", { model_id: "" }, false],
    ["speech.start", {}, true],
    ["speech.start", { language: "en", run: 3 }, true],
    ["speech.start", { model: "openai:whisper-1" }, true],
    ["speech.start", { nope: 1 }, false],
    ["speech.start", { remove_fillers: true, use_gpu: false, keep_loaded_s: 0 }, true],
    ["speech.start", { keep_loaded_s: 86400 }, true],
    ["speech.start", { keep_loaded_s: 86401 }, false],
    ["speech.start", { keep_loaded_s: -1 }, false],
    ["speech.start", { keep_loaded_s: 1.5 }, false],
    ["speech.start", { vocabulary: [{ term: "Kubernetes" }, { term: "Kubernetes", heard_as: "cube er nets" }] }, true],
    ["speech.start", { vocabulary: [{ term: "" }] }, false],
    ["speech.start", { vocabulary: [{ term: "x", heard_as: "y", nope: 1 }] }, false],
    ["speech.start", { vocabulary: Array.from({ length: 201 }, () => ({ term: "x" })) }, false],
    ["speech.audio", { session_id: "s", run: 1, seq: 0, pcm_b64: "AAAA" }, true], // PCM16 little-endian, base64
    ["speech.audio", { session_id: "s", run: 1, seq: 0 }, false],
    ["speech.audio", { session_id: "s", run: 1, seq: 0, pcm_b64: "AAAA", nope: 1 }, false],
    ["speech.stop", { session_id: "s", run: 1 }, true],
    ["speech.stop", { session_id: "s", run: 1, cancel: true }, true],
    ["speech.stop", { session_id: "s", run: 1, nope: 1 }, false],
    ["speech.follow", { session_id: "s" }, true],
    ["speech.follow", { session_id: "s", after: "4" }, true],
    ["speech.follow", { session_id: "s", nope: 1 }, false],
  ])("%s takes %j: %p", (name, params, ok) => {
    expect(accepts(name, params)).toBe(ok);
  });
});

describe("the stream events", () => {
  test.each([
    [{ kind: "phrase", run: 1, text: "hello" }, true],
    [{ kind: "final", run: 1, text: "hello world" }, true],
    [{ kind: "empty", run: 1 }, true],
    [{ kind: "error", run: 1, code: "speech_engine_failed" }, true],
    [{ kind: "ended", run: 1 }, true],
    [{ kind: "gap", floor: 1, head: 5 }, true],
    [{ kind: "phrase", text: "no run" }, false],
    [{ kind: "unknown", run: 1 }, false],
  ])("%j parses: %p", (event, ok) => {
    expect(SpeechStreamEvent.safeParse(event).success).toBe(ok);
  });
});
