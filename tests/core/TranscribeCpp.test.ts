import { describe, expect, test } from "bun:test";

import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import type { LocalAvailability, LocalTranscriber } from "@agent-harness/core/LocalTranscriber";
import { isAiCallError } from "@agent-harness/core/generation/Result";
import type { TranscribeRequest } from "@agent-harness/core/MediaKinds";
import { encodePcm16Wav } from "@agent-harness/core/Wav";

import { localClient } from "./LocalClient";

// The `transcribe_cpp` binding over the shipped `local` provider and a fake port: no engine, no network.

const ADDRESS = "local:whisper-tiny";

class FakePort implements LocalTranscriber {
  readonly seen: { pcm: Float32Array; language: string | null; options: unknown; asked: string | undefined }[] = [];
  constructor(
    private readonly state: LocalAvailability = { available: true },
    private readonly fail: Error | null = null,
  ) {}
  asked: string | undefined;
  availability(model?: string): LocalAvailability {
    this.asked = model;
    return this.state;
  }
  async transcribe(pcm: Float32Array, language: string | null, _signal?: AbortSignal, options?: unknown): Promise<string> {
    if (this.fail !== null) {
      throw this.fail;
    }
    this.seen.push({ pcm, language, options, asked: this.asked });
    return "hello world";
  }
}

const upload = (bytes: Uint8Array, fields: Record<string, string> = {}): TranscribeRequest => ({ kind: "multipart", model: ADDRESS, file: { bytes, contentType: "audio/wav", filename: "a.wav" }, fields });

function wavWith(patch: (view: DataView) => void): Uint8Array {
  const bytes = encodePcm16Wav(new Int16Array([1, 2, 3, 4]));
  patch(new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength));
  return bytes;
}

describe("the local transcription binding", () => {
  test("a WAV upload reaches the port as decoded samples and answers its text at cost zero", async () => {
    const port = new FakePort();
    const answer = await localClient(port).transcribeWire(upload(encodePcm16Wav(new Int16Array([16384, -16384])), { language: "pt" }));
    if (isAiCallError(answer)) throw new Error(answer.message);
    expect(answer.result).toEqual({ text: "hello world", usage: { input_tokens: 0, output_tokens: 0, cost: 0 } });
    expect(answer.providerId).toBe("local");
    expect(Array.from(port.seen[0]!.pcm)).toEqual([0.5, -0.5]);
    expect(port.seen[0]!.language).toBe("pt");
  });

  test.each<{ name: string; address: string; fields: Record<string, string>; options: { model: string; prompt: string | undefined } }>([
    { name: "the model id of the address and the prompt field", address: "local:parakeet-tdt-v3", fields: { prompt: "Kubernetes, Orca" }, options: { model: "parakeet-tdt-v3", prompt: "Kubernetes, Orca" } },
    { name: "the model id and no prompt", address: "local:whisper-tiny", fields: {}, options: { model: "whisper-tiny", prompt: undefined } },
  ])("the port is told $name", async ({ address, fields, options }) => {
    const port = new FakePort();
    await localClient(port).transcribeWire({ ...upload(encodePcm16Wav(new Int16Array([1])), fields), model: address });
    expect(port.seen[0]!.options).toEqual(options);
    expect(port.seen[0]!.asked).toBe(options.model);
  });

  test("a JSON request with inline audio is read the same way", async () => {
    const port = new FakePort();
    const data = Buffer.from(encodePcm16Wav(new Int16Array([8]))).toString("base64");
    const answer = await localClient(port).transcribeWire({ model: ADDRESS, input_audio: { data, format: "wav" }, language: "en" });
    if (isAiCallError(answer)) throw new Error(answer.message);
    expect(answer.result.text).toBe("hello world");
    expect(port.seen[0]!.language).toBe("en");
  });

  test.each([
    ["8 kHz", wavWith((view) => view.setUint32(24, 8000, true))],
    ["stereo", wavWith((view) => view.setUint16(22, 2, true))],
    ["not a WAV (mp3-like bytes)", new Uint8Array([0x49, 0x44, 0x33, 3, 0, 0, 0, 0, 0, 0x21, 0xff, 0xfb])],
  ])("audio refused as %s is unsupported_audio_format", async (_name, bytes) => {
    const port = new FakePort();
    const answer = await localClient(port).transcribeWire(upload(bytes));
    expect(isAiCallError(answer) && answer.code).toBe(AiErrorCode.UnsupportedAudioFormat);
    expect(port.seen).toHaveLength(0);
  });

  test.each([
    ["the port says not available", new FakePort({ available: false, reason: "the model is not downloaded" }), "the model is not downloaded"],
    ["there is no port", undefined, "no local transcriber"],
  ])("when %s the call is speech_not_available with the reason", async (_name, port, reason) => {
    const answer = await localClient(port).transcribeWire(upload(encodePcm16Wav(new Int16Array([1]))));
    expect(isAiCallError(answer) && answer.code).toBe(AiErrorCode.SpeechNotAvailable);
    expect(isAiCallError(answer) && answer.message).toContain(reason);
  });

  test("an engine that throws is speech_engine_failed", async () => {
    const answer = await localClient(new FakePort({ available: true }, new Error("boom"))).transcribeWire(upload(encodePcm16Wav(new Int16Array([1]))));
    expect(isAiCallError(answer) && answer.code).toBe(AiErrorCode.SpeechEngineFailed);
  });

  test("a response_format that is not json is refused", async () => {
    const answer = await localClient(new FakePort()).transcribeWire(upload(encodePcm16Wav(new Int16Array([1])), { response_format: "srt" }));
    expect(isAiCallError(answer) && answer.code).toBe(AiErrorCode.UnsupportedSetting);
  });
});
