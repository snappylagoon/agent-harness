import { describe, expect, test } from "bun:test";

import { EXIT } from "@agent-harness/cli";
import type { Script } from "@agent-harness/client-sdk/testing";
import { SpeechDestination } from "@agent-harness/core/Speech";

import { SERVER, cli } from "./Support";

// `agha speech`: the wire params each command sends and what it prints.

const model = { id: "whisper-tiny", name: "Whisper tiny", description: "d", quality: "poor", recommended: false, languages: ["en", "de"], size_bytes: 45981088, sha256: "x", revision: "r", licence: "MIT", source_url: "https://example.test/model" };
const parakeet = { ...model, id: "parakeet-tdt-v3", name: "Parakeet TDT v3", quality: "good", recommended: true, size_bytes: 739508576 };
const downloading = { state: "downloading", percent: 40, error: null, reason: null };
const ready = { state: "ready", percent: null, error: null, reason: null };

type Seen = { method: string; params: unknown }[];

const answer = (method: string, params: { model?: string; granted?: boolean }): unknown => {
  if (method === "speech.status") {
    return { availability: { available: true, reason: null, platform: "win32", arch: "x64" }, engine: "transcribe-cpp", model, model_state: downloading, models: [{ ...parakeet, status: ready }, { ...model, status: downloading }], backend: { use_gpu: false, active: null, gpu_fallback: null }, destination: { state: SpeechDestination.RemoteNeedsConsent, model: params.model ?? "local:whisper-tiny" } };
  }
  return method === "speech.consent" ? { model: params.model, granted: params.granted } : downloading;
};

const scripted = (seen: Seen): Script =>
  Object.fromEntries(
    ["speech.status", "speech.download", "speech.download_cancel", "speech.model_remove", "speech.consent"].map((method) => [
      method,
      (_: unknown, request: { params: unknown }) => {
        seen.push({ method, params: request.params });
        return answer(method, request.params as { model?: string; granted?: boolean });
      },
    ]),
  ) as unknown as Script;

describe("speech", () => {
  test.each([
    { argv: ["status"], method: "speech.status", params: {}, out: "whisper-tiny" },
    { argv: ["status", "--model", "openai:whisper-1"], method: "speech.status", params: { model: "openai:whisper-1" }, out: "remote_needs_consent (openai:whisper-1)" },
    { argv: ["download", "--consent"], method: "speech.download", params: { consent: true }, out: "model downloading 40%" },
    { argv: ["status"], method: "speech.status", params: {}, out: "parakeet-tdt-v3 (recommended)" },
    { argv: ["download", "parakeet-tdt-v3", "--consent"], method: "speech.download", params: { consent: true, model_id: "parakeet-tdt-v3" }, out: "model downloading 40%" },
    { argv: ["download-cancel"], method: "speech.download_cancel", params: {}, out: "model downloading" },
    { argv: ["download-cancel", "parakeet-tdt-v3"], method: "speech.download_cancel", params: { model_id: "parakeet-tdt-v3" }, out: "model downloading" },
    { argv: ["remove", "parakeet-tdt-v3"], method: "speech.model_remove", params: { model_id: "parakeet-tdt-v3" }, out: "model downloading" },
    { argv: ["consent", "openai:whisper-1"], method: "speech.consent", params: { model: "openai:whisper-1", granted: true }, out: "openai:whisper-1: granted" },
    { argv: ["consent", "openai:whisper-1", "--revoke"], method: "speech.consent", params: { model: "openai:whisper-1", granted: false }, out: "openai:whisper-1: not granted" },
  ])("$argv sends $method", async ({ argv, method, params, out }) => {
    const seen: Seen = [];
    const ran = await cli(["speech", ...argv, ...SERVER], { script: scripted(seen) });
    expect(ran.code).toBe(EXIT.ok);
    expect(seen).toEqual([{ method, params: expect.objectContaining(params) }]);
    expect(ran.out).toContain(out);
  });

  test("download without --consent is a usage error and sends nothing", async () => {
    const seen: Seen = [];
    expect((await cli(["speech", "download", ...SERVER], { script: scripted(seen) })).code).toBe(EXIT.usage);
    expect(seen).toEqual([]);
  });
});
