import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { isAiCallError } from "@agent-harness/core";
import { bytesToBase64 } from "@agent-harness/core/Wav";
import { V1Path } from "@agent-harness/api/v1/Paths";

import { call, cleanup, startServer } from "../api/Support";
import type { Running } from "../api/Support";

// Spike (docs/specs/research/2026-12-16-audio-cpp-spike.md): the repo's own AiClient and REST routes against a running audio.cpp server
// (`audiocpp_server`, listening on 127.0.0.1 only), through a provider with protocol `openai`. Opt-in: it runs only when both variables are set,
// and it starts nothing itself (the server, its models and the JFK sample are the person's, in a temp folder). Not a golden tier.
//   AUDIOCPP_SPIKE_URL=http://127.0.0.1:<port>/v1 AUDIOCPP_SPIKE_SAMPLE=<jfk.wav> [AUDIOCPP_SPIKE_ASR=moonshine-tiny] [AUDIOCPP_SPIKE_TTS=pocket-2m]
//   [AUDIOCPP_SPIKE_VOICE=alba] bun test tests/spikes/AudioCppLive.test.ts

const BASE = process.env["AUDIOCPP_SPIKE_URL"] ?? "";
const SAMPLE = process.env["AUDIOCPP_SPIKE_SAMPLE"] ?? "";
const ASR = process.env["AUDIOCPP_SPIKE_ASR"] ?? "moonshine-tiny";
const TTS = process.env["AUDIOCPP_SPIKE_TTS"] ?? "pocket-2m";
const VOICE = process.env["AUDIOCPP_SPIKE_VOICE"] ?? "alba";
const live = BASE !== "" && SAMPLE !== "";
const REFERENCE = "And so my fellow Americans, ask not what your country can do for you, ask what you can do for your country.";
const SENTENCE = "Please send the report to the team tomorrow morning.";
const CONFIG = join(import.meta.dir, "..", "..", "config");
const temp = mkdtempSync(join(tmpdir(), "spike-audiocpp-"));
const started = performance.now();
const log = (line: string): void => console.log(`[audiocpp ${((performance.now() - started) / 1000).toFixed(1)}s] ${line}`);

const normalise = (text: string): string => text.toLowerCase().replace(/[^a-z0-9\s]/g, "").replace(/\s+/g, " ").trim();

/** Word error rate: the word-level Levenshtein distance over the number of reference words. */
function wer(reference: string, hypothesis: string): number {
  const r = normalise(reference).split(" ");
  const h = normalise(hypothesis).split(" ").filter((word) => word !== "");
  const row = Array.from({ length: h.length + 1 }, (_, j) => j);
  for (let i = 1; i <= r.length; i += 1) {
    let diagonal = row[0]!;
    row[0] = i;
    for (let j = 1; j <= h.length; j += 1) {
      const above = row[j]!;
      row[j] = Math.min(above + 1, row[j - 1]! + 1, diagonal + (r[i - 1] === h[j - 1] ? 0 : 1));
      diagonal = above;
    }
  }
  return row[h.length]! / r.length;
}

/** The user layer (docs/MODELS.md): a lab, two cards, one `openai` provider at the server's base URL, and one link per model. */
const USER = [
  "labs:",
  "  - { id: audiocpp, name: audio.cpp }",
  "models:",
  `  - { id: audiocpp/${ASR}, name: "audio.cpp ASR", context_length: 448, architecture: { input_modalities: [audio], output_modalities: [text] }, top_provider: { max_completion_tokens: 448 }, supported_parameters: [] }`,
  `  - { id: audiocpp/${TTS}, name: "audio.cpp TTS", context_length: 448, architecture: { input_modalities: [text], output_modalities: [audio] }, top_provider: { max_completion_tokens: 448 }, supported_parameters: [] }`,
  "providers:",
  "  - id: audiocpp",
  "    protocol: openai",
  `    connection: { base_url: "${BASE}", attempts: 1, read_timeout: 120 }`,
  "links:",
  `  - { id: "audiocpp:${ASR}", model: audiocpp/${ASR}, key: audiocppAsr }`,
  `  - { id: "audiocpp:${TTS}", model: audiocpp/${TTS}, key: audiocppTts }`,
  "",
].join("\n");

let running: Running;
const audio = (): Uint8Array<ArrayBuffer> => new Uint8Array(readFileSync(SAMPLE));

beforeAll(async () => {
  if (!live) {
    return;
  }
  const dataDir = join(temp, "host");
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(dataDir, "models.user.yaml"), USER);
  const slash = dataDir.replaceAll("\\", "/");
  running = await startServer({
    plugins: [
      { id: "clock", module: "@agent-harness/plugin-clock/System" },
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${slash}/api.db` } },
      { id: "models", module: "@agent-harness/plugin-models/Catalogue", options: { labs: join(CONFIG, "model_labs.yaml"), providers: join(CONFIG, "model_providers.yaml"), user: join(dataDir, "models.user.yaml") } },
      { id: "openai", module: "@agent-harness/plugin-providers/Openai" },
    ] as never,
  });
}, 60_000);

afterAll(async () => {
  await cleanup();
  try {
    rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {
    // a file the OS still holds is a temp file: left for it
  }
});

describe("the wer helper", () => {
  test("one wrong word of four", () => {
    expect(wer("a b c d", "a b x d")).toBe(0.25);
  });
});

describe.skipIf(!live)("AiClient and REST against audio.cpp through an openai provider", () => {
  test("AiClient.transcribeWire: JSON request with inline audio becomes the multipart file", async () => {
    const at = performance.now();
    const answer = await running.host.client.transcribeWire({ model: `audiocpp:${ASR}`, input_audio: { data: bytesToBase64(audio()), format: "wav" } });
    if (isAiCallError(answer)) {
      throw new Error(`transcribeWire failed: ${answer.code} ${answer.message}`);
    }
    log(`AiClient.transcribeWire: ${((performance.now() - at) / 1000).toFixed(2)}s, text ${JSON.stringify(answer.result.text)}`);
    expect(wer(REFERENCE, answer.result.text)).toBeLessThanOrEqual(0.2);
  }, 120_000);

  test("REST POST /audio/transcriptions: multipart upload", async () => {
    const form = new FormData();
    form.set("model", `audiocpp:${ASR}`);
    form.set("file", new Blob([audio()], { type: "audio/wav" }), "jfk.wav");
    const at = performance.now();
    const response = await fetch(`${running.url}${V1Path.Transcriptions}`, { method: "POST", headers: { Authorization: "Bearer agha_ann_secret" }, body: form });
    const body = (await response.json()) as { text?: string };
    log(`REST transcriptions: ${response.status} ${((performance.now() - at) / 1000).toFixed(2)}s ${JSON.stringify(body)}`);
    expect(response.status).toBe(200);
    expect(wer(REFERENCE, body.text ?? "")).toBeLessThanOrEqual(0.2);
  }, 120_000);

  test("AiClient.speechWire: text to speech returns WAV bytes that transcribe back to the sentence", async () => {
    const at = performance.now();
    const spoken = await running.host.client.speechWire({ model: `audiocpp:${TTS}`, input: SENTENCE, voice: VOICE });
    if (isAiCallError(spoken)) {
      throw new Error(`speechWire failed: ${spoken.code} ${spoken.message}`);
    }
    const bytes = spoken.result.bytes;
    log(`AiClient.speechWire: ${((performance.now() - at) / 1000).toFixed(2)}s, ${bytes.byteLength} bytes, ${spoken.result.contentType}`);
    expect(String.fromCharCode(...bytes.subarray(0, 4))).toBe("RIFF");
    const back = await running.host.client.transcribeWire({ model: `audiocpp:${ASR}`, input_audio: { data: bytesToBase64(bytes), format: "wav" } });
    if (isAiCallError(back)) {
      throw new Error(`round trip failed: ${back.code} ${back.message}`);
    }
    log(`round trip text ${JSON.stringify(back.result.text)}`);
    expect(wer(SENTENCE, back.result.text)).toBeLessThanOrEqual(0.2);
  }, 120_000);

  test("REST POST /audio/speech: JSON in, WAV out", async () => {
    const at = performance.now();
    const { response } = await call(running, "POST", V1Path.Speech, { body: { model: `audiocpp:${TTS}`, input: SENTENCE, voice: VOICE, response_format: "wav" } });
    const bytes = new Uint8Array(await response.arrayBuffer());
    log(`REST speech: ${response.status} ${((performance.now() - at) / 1000).toFixed(2)}s ${response.headers.get("content-type")} ${bytes.byteLength} bytes`);
    expect(response.status).toBe(200);
    expect(String.fromCharCode(...bytes.subarray(0, 4))).toBe("RIFF");
  }, 120_000);
});
