import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiErrorCode, SpeechDestination, SpeechEventKind } from "@agent-harness/core";
import { SPEECH_FRAME_BYTES } from "@agent-harness/core/Speech";
import type { LocalTranscriber } from "@agent-harness/core/LocalTranscriber";
import { bytesToBase64 } from "@agent-harness/core/Wav";
import { ModelLibrary, WHISPER_TINY } from "@agent-harness/host";
import { HARNESS_PREFIX } from "@agent-harness/protocol";

import { Frames, call, cleanup, startServer } from "./Support";
import type { Running } from "./Support";

// Remote dictation, two hosts in one process: host A dictates through a provider of protocol `openai` whose base_url is host B's
// /api/v1/ai, so the phrases reach B's transcription route (B's own local engine, a fake). Loopback only, no network, temp dirs only.

const S = `${HARNESS_PREFIX}/speech`;
const CONFIG = join(import.meta.dir, "..", "..", "config");
const temp = mkdtempSync(join(tmpdir(), "api-speech-remote-"));
const TOKEN = "agha_ann_secret"; // scopes ["*"]: holds ai:perception
const TOKEN_ENV = "SPEECH_REMOTE_B_TOKEN";
const REMOTE = "hostb:local:whisper-tiny"; // provider `hostb`, the model id B knows
const TEXT_FROM_B = "text from host b";
const noFetch = (async () => {
  throw new Error("no network in this test");
}) as unknown as typeof fetch;

const READY = { ...WHISPER_TINY, fileName: "ready.gguf", revision: "r1", sizeBytes: 4 };
const frame = (level: number): string => bytesToBase64(new Uint8Array(new Int16Array(SPEECH_FRAME_BYTES / 2).fill(level).buffer));

/** A fake engine that counts its calls. */
const counting = (text: string, calls: { count: number }): LocalTranscriber => ({
  availability: () => ({ available: true }),
  transcribe: async () => {
    calls.count += 1;
    return text;
  },
});

async function open(name: string, text: string, calls: { count: number }, user?: string): Promise<Running> {
  const dataDir = join(temp, name);
  mkdirSync(join(dataDir, "speech", "models", READY.revision), { recursive: true });
  writeFileSync(join(dataDir, "speech", "models", READY.revision, READY.fileName), "gguf");
  if (user !== undefined) {
    writeFileSync(join(dataDir, "models.user.yaml"), user);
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
    localTranscriber: counting(text, calls),
    speech: { models: new ModelLibrary({ dataDir, fetch: noFetch, entries: [READY] }), dataDir },
  });
}

const callsA = { count: 0 };
const callsB = { count: 0 };
let a: Running;
let b: Running;

beforeAll(async () => {
  process.env[TOKEN_ENV] = TOKEN;
  b = await open("b", TEXT_FROM_B, callsB);
  // the shipped files have no card for the remote model (the local `speech/` cards are layered in only for `local:` addresses), so the user layer brings its own
  const user = [
    "models:",
    "  - id: openai/whisper-tiny",
    "    name: Whisper tiny",
    "    context_length: 448",
    "    architecture: { input_modalities: [audio], output_modalities: [text] }",
    "    top_provider: { max_completion_tokens: 448 }",
    "    supported_parameters: []",
    "providers:",
    `  - id: hostb`,
    "    protocol: openai",
    `    connection: { base_url: "${b.url}/api/v1/ai", attempts: 1, read_timeout: 20 }`,
    `    credential_ref: "secret:env:${TOKEN_ENV}"`,
    "models:",
    `  - { id: openai/whisper-tiny, name: "Whisper tiny", context_length: 448, architecture: { input_modalities: [audio], output_modalities: [text] }, top_provider: { max_completion_tokens: 448 }, supported_parameters: [] }`,
    "links:",
    `  - { id: "${REMOTE}", model: openai/whisper-tiny, key: remoteTiny }`,
    "",
  ].join("\n");
  a = await open("a", "text from host a", callsA, user);
}, 60_000);

afterAll(async () => {
  delete process.env[TOKEN_ENV];
  await cleanup();
  try {
    rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {
    // a database file the OS still holds is a temp file: left for it
  }
});

const start = (run: number) => call(a, "POST", `${S}/sessions`, { body: { model: REMOTE, run } });
const consent = (granted: boolean) => call(a, "POST", `${S}/consent`, { body: { model: REMOTE, granted } });

describe("dictation through another host", () => {
  test("the remote address needs consent, then phrases come back from host B", async () => {
    expect((await call(a, "GET", `${S}?model=${REMOTE}`)).json.data.destination.state).toBe(SpeechDestination.RemoteNeedsConsent);
    expect((await start(1)).json.error.code).toBe(AiErrorCode.SpeechConsentRequired);
    expect((await consent(true)).json.data).toEqual({ model: REMOTE, granted: true });

    const started = await start(5);
    expect(started.status).toBe(200);
    const sessionId = started.json.data.session_id;
    const frames = await Frames.open(a.url);
    await frames.hello(TOKEN);
    frames.send({ id: 1, method: "speech.follow", params: { session_id: sessionId } });
    const seen: any[] = [];
    const pattern = [...Array(3).fill(6500), ...Array(8).fill(0)];
    for (const [seq, level] of pattern.entries()) {
      frames.send({ id: 100 + seq, method: "speech.audio", params: { session_id: sessionId, run: 5, seq, pcm_b64: frame(level) } });
      seen.push(...(await frames.until((got) => got.id === 100 + seq)));
    }
    await call(a, "POST", `${S}/sessions/${sessionId}/stop`, { body: { run: 5 } });
    seen.push(...(await frames.until((got) => got.event?.kind === SpeechEventKind.Ended)));
    frames.socket.close();
    expect(seen.filter((got) => got.event !== undefined).map((got) => got.event)).toEqual([
      { kind: SpeechEventKind.Phrase, run: 5, text: TEXT_FROM_B },
      { kind: SpeechEventKind.Final, run: 5, text: TEXT_FROM_B },
      { kind: SpeechEventKind.Ended, run: 5 },
    ]);
    expect([callsB.count, callsA.count]).toEqual([1, 0]);
  }, 30_000);

  test("a revoked consent refuses the next start again", async () => {
    expect((await consent(true)).json.data.granted).toBe(true);
    expect((await consent(false)).json.data).toEqual({ model: REMOTE, granted: false });
    expect((await start(2)).json.error.code).toBe(AiErrorCode.SpeechConsentRequired);
  });
});
