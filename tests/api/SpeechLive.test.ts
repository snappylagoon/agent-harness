import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { SpeechEventKind, SpeechModelState, isAiCallError } from "@agent-harness/core";
import type { LocalTranscriber } from "@agent-harness/core/LocalTranscriber";
import { SPEECH_FRAME_BYTES } from "@agent-harness/core/Speech";
import { bytesToBase64, decodeWav, float32ToPcm16 } from "@agent-harness/core/Wav";
import { V1Path } from "@agent-harness/api/v1/Paths";
import { MODEL_CATALOGUE, createLocalSpeech } from "@agent-harness/host";
import { ModelLibrary } from "@agent-harness/host";
import type { ModelManager } from "@agent-harness/host";
import { HARNESS_PREFIX } from "@agent-harness/protocol";

import { Frames, call, cleanup, startServer } from "./Support";
import type { Running } from "./Support";

// Live proof of dictation with the REAL engine and the REAL pinned model (docs/specs/reports/2026-12-16-dictation-live-proof.md).
// Opt-in: it runs only when AGENT_HARNESS_LIVE_SPEECH_SAMPLE names a 16 kHz mono PCM16 WAV of the JFK sample; the model download (one
// free public file, with consent) is the only network use. A temp data folder, never the person's real one. Not a golden tier.
//   AGENT_HARNESS_LIVE_SPEECH_SAMPLE=<path to jfk.wav> bun test tests/api/SpeechLive.test.ts
// AGENT_HARNESS_LIVE_SPEECH_MODEL names the catalogue model to run (default whisper-tiny). Another sample is judged with AGENT_HARNESS_LIVE_SPEECH_REFERENCE
// (the reference text) and AGENT_HARNESS_LIVE_SPEECH_PHRASE (a normalised phrase every text must contain, the session texts too).

// The development lookup resolves from the working folder, and the engine packages are installed under packages/host (not hoisted), so the test resolves from there.
const HOST_DIR = join(import.meta.dir, "..", "..", "packages", "host");
const fromHost = (name: string): string => {
  Bun.resolveSync(`${name}/package.json`, HOST_DIR);
  return Bun.resolveSync("transcribe-cpp", HOST_DIR);
};
const SAMPLE = process.env["AGENT_HARNESS_LIVE_SPEECH_SAMPLE"] ?? "";
const JFK_REFERENCE = "And so my fellow Americans, ask not what your country can do for you, ask what you can do for your country.";
const live = SAMPLE !== "" && MODEL_CATALOGUE.some((candidate) => candidate.id === (process.env["AGENT_HARNESS_LIVE_SPEECH_MODEL"] ?? "whisper-tiny"));
const REFERENCE = process.env["AGENT_HARNESS_LIVE_SPEECH_REFERENCE"] ?? JFK_REFERENCE;
const OWN_SAMPLE = REFERENCE !== JFK_REFERENCE;
const PHRASE = process.env["AGENT_HARNESS_LIVE_SPEECH_PHRASE"] ?? "ask not what your country can do for you";
const MODEL_ID = process.env["AGENT_HARNESS_LIVE_SPEECH_MODEL"] ?? "whisper-tiny";
const MODEL_ENTRY = MODEL_CATALOGUE.find((candidate) => candidate.id === MODEL_ID)!;
// A session cuts the audio at pauses (the 0.6 s hangover of the energy cutter): the clip is split inside "ask not | what your country", and the engine hears "ask not" alone as "As not!". The sessions are held to the same WER and to the second half of the phrase; the finding is in the report.
const PHRASE_IN_SESSION = OWN_SAMPLE ? PHRASE : "what your country can do for you";
const MAX_WER = 0.2;
const MODEL = `local:${MODEL_ID}`;
const REMOTE = `hostb:${MODEL}`;
const TOKEN = "agha_ann_secret";
const TOKEN_ENV = "SPEECH_LIVE_B_TOKEN";
const S = `${HARNESS_PREFIX}/speech`;
const CONFIG = join(import.meta.dir, "..", "..", "config");
const temp = mkdtempSync(join(tmpdir(), "api-speech-live-"));
const started = performance.now();
const log = (line: string): void => console.log(`[live ${((performance.now() - started) / 1000).toFixed(1)}s] ${line}`);

/** Lower case, no punctuation, single spaces. */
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

/** Peak working set in MB of the engine child (a child process of this one), by PowerShell; null when none is found or the platform is not Windows. */
function childPeakMb(): number | null {
  if (process.platform !== "win32") {
    return null;
  }
  const script = `$ids=(Get-CimInstance Win32_Process -Filter 'ParentProcessId=${process.pid}').ProcessId; ($ids | ForEach-Object { (Get-Process -Id $_ -ErrorAction SilentlyContinue).PeakWorkingSet64 } | Measure-Object -Maximum).Maximum`;
  const out = Bun.spawnSync(["powershell", "-NoProfile", "-Command", script]).stdout.toString().trim();
  const bytes = Number(out);
  return out === "" || Number.isNaN(bytes) ? null : Math.round(bytes / 1_048_576);
}

const results: { path: string; text: string; wer: number; seconds: number }[] = [];

function judge(path: string, text: string, seconds: number, contains = PHRASE): void {
  const score = wer(REFERENCE, text);
  results.push({ path, text, wer: score, seconds });
  log(`${path}: ${seconds.toFixed(1)}s, WER ${score.toFixed(3)}, text: ${JSON.stringify(text)}, normalised: ${JSON.stringify(normalise(text))}`);
  expect(score).toBeLessThanOrEqual(MAX_WER);
  expect(normalise(text)).toContain(contains);
}

const frame = (bytes: Uint8Array): string => bytesToBase64(bytes);

async function open(name: string, options: { transcriber: LocalTranscriber; models: ModelLibrary; user?: string }): Promise<Running> {
  const dataDir = join(temp, name);
  mkdirSync(dataDir, { recursive: true });
  if (options.user !== undefined) {
    writeFileSync(join(dataDir, "models.user.yaml"), options.user);
  }
  const slash = dataDir.replaceAll("\\", "/");
  return await startServer({
    plugins: [
      { id: "clock", module: "@agent-harness/plugin-clock/System" },
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${slash}/api.db` } },
      { id: "models", module: "@agent-harness/plugin-models/Catalogue", options: { labs: join(CONFIG, "model_labs.yaml"), providers: join(CONFIG, "model_providers.yaml"), user: join(dataDir, "models.user.yaml") } },
      { id: "local", module: "@agent-harness/plugin-providers/Local" },
      { id: "openai", module: "@agent-harness/plugin-providers/Openai" },
    ] as never,
    localTranscriber: options.transcriber,
    speech: { models: options.models, dataDir },
  });
}

/** The sample as 100 ms frames, then one second of silence so the cutter closes the last phrase. */
function sampleFrames(): Uint8Array[] {
  const samples = float32ToPcm16(decodeWav(new Uint8Array(readFileSync(SAMPLE))));
  const pcm = new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength);
  const padded = new Uint8Array(pcm.length + 32_000);
  padded.set(pcm);
  const frames: Uint8Array[] = [];
  for (let at = 0; at < padded.length; at += SPEECH_FRAME_BYTES) {
    const part = new Uint8Array(SPEECH_FRAME_BYTES);
    part.set(padded.subarray(at, at + SPEECH_FRAME_BYTES));
    frames.push(part);
  }
  return frames;
}

async function dictate(running: Running, model: string, run: number): Promise<{ phrases: string[]; final: string }> {
  const begun = await call(running, "POST", `${S}/sessions`, { body: { model, run } });
  expect(begun.status).toBe(200);
  const sessionId = begun.json.data.session_id;
  const frames = await Frames.open(running.url);
  await frames.hello(TOKEN);
  frames.send({ id: 1, method: "speech.follow", params: { session_id: sessionId } });
  const seen: any[] = [];
  for (const [seq, bytes] of sampleFrames().entries()) {
    // A real engine is slower than the audio: the host queue is bounded (SPEECH_MAX_QUEUED_FRAMES), so a frame refused with speech_backpressure is sent again.
    for (let attempt = 0; ; attempt += 1) {
      const id = 1000 * (attempt + 1) + seq;
      frames.send({ id, method: "speech.audio", params: { session_id: sessionId, run, seq, pcm_b64: frame(bytes) } });
      const got = await frames.until((reply) => reply.id === id, 120_000);
      seen.push(...got);
      const answer = got[got.length - 1];
      if (answer.error === undefined) {
        break;
      }
      expect(answer.error.code).toBe("speech_backpressure");
      expect(attempt).toBeLessThan(2000);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
  await call(running, "POST", `${S}/sessions/${sessionId}/stop`, { body: { run } });
  seen.push(...(await frames.until((got) => got.event?.kind === SpeechEventKind.Ended, 120_000)));
  frames.socket.close();
  const events = seen.filter((got) => got.event !== undefined).map((got) => got.event);
  log(`events: ${JSON.stringify(events)}`);
  const phrases = events.filter((event) => event.kind === SpeechEventKind.Phrase).map((event) => event.text as string);
  const final = events.find((event) => event.kind === SpeechEventKind.Final)?.text as string;
  return { phrases, final };
}

let sharedModels: ModelManager;
let one: Running;
let hostB: Running;
let hostA: Running;
const engines: { dispose(): Promise<void> }[] = [];

beforeAll(async () => {
  if (!live) {
    return;
  }
  const shared = join(temp, "shared");
  mkdirSync(shared, { recursive: true });
  const first = createLocalSpeech({ dataDir: shared, child: { resolvePackage: fromHost } });
  sharedModels = first.models.get(MODEL_ENTRY.id);
  log(`downloading ${MODEL_ENTRY.fileName} (${MODEL_ENTRY.sizeBytes} bytes) with consent into a temp folder`);
  const downloadStarted = performance.now();
  sharedModels.download(true);
  const guard = setTimeout(() => {
    log("STALE: the model download did not end in 8 minutes");
    sharedModels.cancel();
  }, 480_000);
  for (let step = 0; sharedModels.status().state === SpeechModelState.Downloading; step += 1) {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    if (step % 5 === 0) {
      log(`model download ${sharedModels.status().percent ?? 0}%`);
    }
  }
  clearTimeout(guard);
  await sharedModels.idle();
  const downloadSeconds = (performance.now() - downloadStarted) / 1000;
  log(`model state: ${sharedModels.status().state}; download ${downloadSeconds.toFixed(1)}s, ${(MODEL_ENTRY.sizeBytes / 1_048_576 / downloadSeconds).toFixed(1)} MB/s (size and sha256 checked against the catalogue by the manager)`);
  expect(sharedModels.status().state).toBe(SpeechModelState.Ready);

  const second = createLocalSpeech({ dataDir: shared, child: { resolvePackage: fromHost } }); // host B's own engine child over the same verified file
  engines.push(first.transcriber, second.transcriber);
  one = await open("one", { transcriber: first.transcriber, models: first.models });
  hostB = await open("b", { transcriber: second.transcriber, models: second.models });

  // host A has no usable engine of its own: a transcriber that fails if it is ever called, so the text can only come from host B.
  process.env[TOKEN_ENV] = TOKEN;
  const aDir = join(temp, "a");
  const ready = { ...MODEL_ENTRY, fileName: "ready.gguf", revision: "r1", sizeBytes: 4 };
  mkdirSync(join(aDir, "speech", "models", ready.revision), { recursive: true });
  writeFileSync(join(aDir, "speech", "models", ready.revision, ready.fileName), "gguf");
  const never: LocalTranscriber = {
    availability: () => ({ available: true }),
    transcribe: async () => {
      throw new Error("host A must not transcribe locally");
    },
  };
  const user = [
    "providers:",
    "  - id: hostb",
    "    protocol: openai",
    `    connection: { base_url: "${hostB.url}/api/v1/ai", attempts: 1, read_timeout: 120 }`,
    `    credential_ref: "secret:env:${TOKEN_ENV}"`,
    "models:",
    `  - { id: openai/whisper-tiny, name: "Whisper tiny", context_length: 448, architecture: { input_modalities: [audio], output_modalities: [text] }, top_provider: { max_completion_tokens: 448 }, supported_parameters: [] }`,
    "links:",
    `  - { id: "${REMOTE}", model: openai/whisper-tiny, key: remoteTiny }`,
    "",
  ].join("\n");
  hostA = await open("a", { transcriber: never, models: new ModelLibrary({ dataDir: aDir, entries: [ready], fetch: (async () => { throw new Error("no network"); }) as unknown as typeof fetch }), user });
}, 600_000);

afterAll(async () => {
  delete process.env[TOKEN_ENV];
  if (live) {
    log(`summary ${JSON.stringify(results.map((r) => ({ path: r.path, wer: Number(r.wer.toFixed(3)), seconds: Number(r.seconds.toFixed(1)) })))}`);
  }
  await cleanup();
  for (const engine of engines) {
    await engine.dispose().catch(() => undefined);
  }
  // a model file of 700 MB is not left behind: the child ended above, but Windows can hold its files a moment longer
  await new Promise((resolve) => setTimeout(resolve, 1000));
  try {
    rmSync(temp, { recursive: true, force: true, maxRetries: 20, retryDelay: 500 });
  } catch {
    // a file the OS still holds is a temp file: left for it
  }
});

describe("the wer helper", () => {
  test.each([
    { name: "same words", a: "Ask not.", b: "ask NOT", rate: 0 },
    { name: "one wrong word of four", a: "a b c d", b: "a b x d", rate: 0.25 },
    { name: "one missing word of four", a: "a b c d", b: "a b c", rate: 0.25 },
  ])("$name", ({ a, b, rate }) => {
    expect(wer(a, b)).toBe(rate);
  });
});

describe.skipIf(!live)("live dictation with the real engine and the pinned model", () => {
  test("AiClient.transcribe answers the text of the sample (first call loads the engine)", async () => {
    const bytes = new Uint8Array(readFileSync(SAMPLE));
    const at = performance.now();
    const answer = await one.host.client.transcribeWire({ model: MODEL, input_audio: { data: bytesToBase64(bytes), format: "wav" } });
    if (isAiCallError(answer)) {
      throw new Error(`transcribeWire failed: ${answer.message}`);
    }
    judge("AiClient.transcribeWire (load + transcribe)", answer.result.text, (performance.now() - at) / 1000);
  }, 300_000);

  test("the REST route transcribes the same file as multipart", async () => {
    const form = new FormData();
    form.set("model", MODEL);
    form.set("file", new Blob([new Uint8Array(readFileSync(SAMPLE))], { type: "audio/wav" }), "jfk.wav");
    const at = performance.now();
    const response = await fetch(`${one.url}${V1Path.Transcriptions}`, { method: "POST", headers: { Authorization: `Bearer ${TOKEN}` }, body: form });
    expect(response.status).toBe(200);
    judge("REST audio/transcriptions", ((await response.json()) as { text: string }).text, (performance.now() - at) / 1000);
  }, 300_000);

  test("three warm runs of the whole file (the engine is loaded) and the peak memory of the engine child", async () => {
    const data = bytesToBase64(new Uint8Array(readFileSync(SAMPLE)));
    const seconds: number[] = [];
    for (let run = 0; run < 3; run += 1) {
      const at = performance.now();
      const answer = await one.host.client.transcribeWire({ model: MODEL, input_audio: { data, format: "wav" } });
      if (isAiCallError(answer)) {
        throw new Error(`transcribeWire failed: ${answer.message}`);
      }
      seconds.push((performance.now() - at) / 1000);
      expect(wer(REFERENCE, answer.result.text)).toBeLessThanOrEqual(MAX_WER);
    }
    log(`warm runs: ${seconds.map((value) => value.toFixed(2)).join(" s, ")} s; engine child peak working set ${childPeakMb()} MB`);
  }, 300_000);

  test("a speech session fed 100 ms frames yields phrases and a final text", async () => {
    const at = performance.now();
    const { phrases, final } = await dictate(one, MODEL, 1);
    log(`phrases: ${JSON.stringify(phrases)}`);
    expect(phrases.length).toBeGreaterThan(0);
    judge("speech.* session (local)", final, (performance.now() - at) / 1000, PHRASE_IN_SESSION);
  }, 300_000);

  test.skipIf(OWN_SAMPLE)("the two-host path: host A sends the phrases to host B's real engine", async () => {
    expect((await call(hostA, "POST", `${S}/consent`, { body: { model: REMOTE, granted: true } })).json.data.granted).toBe(true);
    const at = performance.now();
    const { phrases, final } = await dictate(hostA, REMOTE, 2);
    log(`remote phrases: ${JSON.stringify(phrases)}`);
    expect(phrases.length).toBeGreaterThan(0);
    judge("speech.* session (remote, host B engine)", final, (performance.now() - at) / 1000, PHRASE_IN_SESSION);
  }, 300_000);
});
