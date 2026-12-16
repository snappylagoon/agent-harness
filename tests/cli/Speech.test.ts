import { describe, expect, test } from "bun:test";

import { EXIT } from "@agent-harness/cli";
import type { Script } from "@agent-harness/client-sdk/testing";
import { SpeechDestination } from "@agent-harness/core/Speech";

import { SERVER, cli } from "./Support";

// `agha speech`: the wire params each command sends and what it prints.

const model = { id: "whisper-tiny-q8", name: "Whisper tiny", size_bytes: 45981088, sha256: "x", revision: "r", licence: "MIT", source_url: "https://example.test/model" };
const downloading = { state: "downloading", percent: 40, error: null };

type Seen = { method: string; params: unknown }[];

const answer = (method: string, params: { model?: string; granted?: boolean }): unknown => {
  if (method === "speech.status") {
    return { availability: { available: true, reason: null, platform: "win32", arch: "x64" }, engine: "transcribe-cpp", model, model_state: downloading, destination: { state: SpeechDestination.RemoteNeedsConsent, model: params.model ?? "local:whisper-tiny" } };
  }
  return method === "speech.consent" ? { model: params.model, granted: params.granted } : downloading;
};

const scripted = (seen: Seen): Script =>
  Object.fromEntries(
    ["speech.status", "speech.download", "speech.download_cancel", "speech.consent"].map((method) => [
      method,
      (_: unknown, request: { params: unknown }) => {
        seen.push({ method, params: request.params });
        return answer(method, request.params as { model?: string; granted?: boolean });
      },
    ]),
  ) as unknown as Script;

describe("speech", () => {
  test.each([
    { argv: ["status"], method: "speech.status", params: {}, out: "Whisper tiny" },
    { argv: ["status", "--model", "openai:whisper-1"], method: "speech.status", params: { model: "openai:whisper-1" }, out: "remote_needs_consent (openai:whisper-1)" },
    { argv: ["download", "--consent"], method: "speech.download", params: { consent: true }, out: "model downloading 40%" },
    { argv: ["download-cancel"], method: "speech.download_cancel", params: {}, out: "model downloading" },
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
