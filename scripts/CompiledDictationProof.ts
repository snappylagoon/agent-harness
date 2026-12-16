// Proof that dictation works in the engine BUNDLE exactly as the packaged desktop app runs it (docs/specs/reports/2026-12-16-compiled-dictation-proof.md).
//
//   bun scripts/CompiledDictationProof.ts --work <new or empty folder> --sample <jfk.wav> --model <catalogue id>=<gguf file> [--model ...] [--gpu on|off|both] [--bare-env] [--keep]
//
// What it does, all inside <work> (never src-tauri, never the person's app data, never a port or process it did not start):
//   1. builds the engine bundle as PrepareManagedDesktop.ts does (`BuildSidecar --script --minify`), packs the speech engine (PackageEngine.ts), copies the Bun runtime;
//      the layout is the managed one: <work>/build/{engine/engine.js, runtime/bun.exe, speech-engine/<platform>-<arch>};
//   2. starts `runtime/bun.exe --no-env-file --no-install engine/engine.js --data <work>/data` with the environment of the native outer (SystemRoot, TEMP, TMP, APPDATA,
//      LOCALAPPDATA, the data folder and a launch token: no PATH), on port 0;
//   3. puts each --model file where the manager expects it (<data>/speech/models/<revision>/<file>) and drives the host's speech methods over HTTP and the socket:
//      speech.status, a session of 100 ms PCM16 frames (speech.audio, speech.follow, stop) and the whole-file REST transcription, with the GPU on and off;
//   4. judges every text (WER against the JFK reference, and the phrase) and prints `RESULT` lines; the exit code is non-zero when one fails.
// A step that does not answer in its limit prints `STALE: <step>`. Only the process this script started is ever stopped (by its pid).
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { randomBytes } from "node:crypto";

import { modelEntry } from "../packages/core/src/SpeechCatalogue";
import { SPEECH_FRAME_BYTES } from "../packages/core/src/Speech";
import { bytesToBase64, decodeWav, float32ToPcm16 } from "../packages/core/src/Wav";
import { V1Path } from "../apps/agent-harness-api/src/v1/Paths";
import { packageEngine } from "./PackageEngine";

const ROOT = resolve(import.meta.dir, "..");
const args = process.argv.slice(2);
const values = (name: string): string[] => args.flatMap((a, i) => (a === name ? [args[i + 1]!] : []));
const one = (name: string): string | undefined => values(name)[0];
const work = one("--work");
const sample = one("--sample");
const models = values("--model").map((spec) => {
  const [id, file] = spec.split("=");
  const entry = id === undefined ? undefined : modelEntry(id);
  if (entry === undefined || file === undefined || !existsSync(file)) throw new Error(`--model <catalogue id>=<existing file>: ${spec}`);
  return { entry, file: resolve(file) };
});
if (work === undefined || sample === undefined || models.length === 0) {
  console.error("usage: bun scripts/CompiledDictationProof.ts --work <folder> --sample <jfk.wav> --model <id>=<gguf> [--model ...] [--gpu on|off|both] [--bare-env] [--keep]");
  process.exit(2);
}
const gpuModes: boolean[] = (one("--gpu") ?? "both") === "both" ? [false, true] : [one("--gpu") === "on"];
const base = resolve(work);
const build = join(base, "build");
const data = join(base, "data");
const started = performance.now();
const log = (line: string): void => console.log(`[proof ${((performance.now() - started) / 1000).toFixed(1)}s] ${line}`);

const REFERENCE = "And so my fellow Americans, ask not what your country can do for you, ask what you can do for your country.";
const PHRASE = "ask not what your country can do for you";
const MAX_WER = 0.2;
const normalise = (text: string): string => text.toLowerCase().replace(/[^a-z0-9\s]/g, "").replace(/\s+/g, " ").trim();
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

const failures: string[] = [];
function judge(name: string, text: string, seconds: number, phrase = PHRASE): void {
  const score = wer(REFERENCE, text);
  const ok = score <= MAX_WER && normalise(text).includes(phrase);
  console.log(`RESULT ${ok ? "PASS" : "FAIL"} ${name} seconds=${seconds.toFixed(1)} wer=${score.toFixed(3)} text=${JSON.stringify(text)}`);
  if (!ok) failures.push(name);
}

/** A step with a limit: `STALE: <step>` when it passes it. */
async function within<T>(step: string, ms: number, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stale = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      console.error(`STALE: ${step}`);
      reject(new Error(`STALE: ${step}`));
    }, ms);
  });
  try {
    return await Promise.race([work, stale]);
  } finally {
    clearTimeout(timer);
  }
}

// 1. the build, as the managed preparation does it
async function buildBundle(): Promise<void> {
  if (existsSync(join(build, "engine/engine.js")) && existsSync(join(build, "runtime/bun.exe"))) {
    log("build: reusing the bundle in the work folder");
    return;
  }
  mkdirSync(join(build, "engine"), { recursive: true });
  mkdirSync(join(build, "runtime"), { recursive: true });
  const at = performance.now();
  const built = spawnSync(process.execPath, ["--no-install", "--no-env-file", join(ROOT, "scripts/BuildSidecar.ts"), join(ROOT, "apps/agent-harness-api/src/ManagedDesktopEntry.ts"), join(build, "engine/engine.js"), "--script", "--minify", "--registered-workers"], { cwd: ROOT, stdio: "inherit", timeout: 300_000 });
  if (built.status !== 0) throw new Error("the engine bundle did not build");
  log(`build: engine bundle in ${((performance.now() - at) / 1000).toFixed(1)}s`);
  for (const name of ["model_labs.yaml", "model_providers.yaml", "system_prompt.md"]) copyFileSync(join(ROOT, "config", name), join(build, "engine", name));
  copyFileSync(process.execPath, join(build, "runtime/bun.exe"));
  const packed = await packageEngine(ROOT, build);
  if (packed === null) throw new Error("no speech engine for this platform");
  log(`build: speech engine packed at ${packed}`);
}

// 2. the engine, started as the native outer starts it
type Engine = { readonly url: string; readonly pid: number; readonly stop: () => Promise<void> };
async function startEngine(token: string): Promise<Engine> {
  const exe = join(build, "runtime/bun.exe");
  const env: Record<string, string> = { SystemRoot: process.env["SystemRoot"] ?? "C:/Windows", AGENT_HARNESS_DATA_DIR: data, AGENT_HARNESS_LAUNCH_TOKEN: token };
  // --bare-env: only SystemRoot and AGENT_HARNESS_*, nothing else (stricter than the outer, which also passes APPDATA, LOCALAPPDATA, TEMP, TMP)
  for (const name of args.includes("--bare-env") ? [] : ["APPDATA", "LOCALAPPDATA", "TEMP", "TMP"]) if (process.env[name] !== undefined) env[name] = process.env[name]!;
  const child = Bun.spawn([exe, "--no-env-file", "--no-install", join(build, "engine/engine.js"), "--data", data], { cwd: dirname(exe), env, stdin: "pipe", stdout: "pipe", stderr: "pipe", windowsHide: true });
  log(`engine: pid ${child.pid}, environment keys ${Object.keys(env).join(",")}`);
  let stderr = "";
  void (async () => {
    for await (const chunk of child.stderr) stderr += new TextDecoder().decode(chunk);
  })();
  const reader = child.stdout.getReader();
  let out = "";
  const url = await within("the engine did not print its listening line in 90 s", 90_000, (async () => {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) throw new Error(`the engine ended before it listened (exit ${child.exitCode}); stderr: ${stderr}`);
      out += new TextDecoder().decode(value);
      const line = out.split("\n").find((candidate) => candidate.includes("\"listening\""));
      if (line !== undefined) return (JSON.parse(line) as { url: string }).url;
    }
  })());
  log(`engine: listening on ${url}`);
  return {
    url,
    pid: child.pid,
    stop: async () => {
      try {
        child.stdin.end();
      } catch {
        // already closed
      }
      const ended = await Promise.race([child.exited, new Promise<null>((resolveTimer) => setTimeout(() => resolveTimer(null), 10_000))]);
      if (ended === null) child.kill();
      await child.exited;
      log(`engine: ended (exit ${child.exitCode}); stderr tail: ${JSON.stringify(stderr.slice(-400))}`);
    },
  };
}

// 3. the calls
const S = "/api/v1/harness/speech";
const call = async (engine: Engine, token: string, verb: string, path: string, body?: unknown): Promise<{ status: number; json: any }> => {
  const response = await fetch(`${engine.url}${path}`, { method: verb, headers: { Authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: response.status, json: await response.json().catch(() => null) };
};

class Socket {
  private readonly queue: any[] = [];
  private wake: (() => void) | null = null;
  private constructor(readonly socket: WebSocket) {
    socket.addEventListener("message", (event) => {
      this.queue.push(JSON.parse(String(event.data)));
      this.wake?.();
    });
  }
  static async open(url: string, token: string): Promise<Socket> {
    const socket = new WebSocket(`${url.replace("http", "ws")}/api/v1/harness/ws`, "agent-harness.v1");
    await new Promise<void>((resolveOpen, reject) => {
      socket.addEventListener("open", () => resolveOpen());
      socket.addEventListener("error", () => reject(new Error("the socket did not open")));
    });
    const opened = new Socket(socket);
    socket.send(JSON.stringify({ ctl: "auth.hello", token, protocol: { min: 1, max: 1 } }));
    const hello = await opened.next(10_000);
    if (hello.ctl === "auth.error") throw new Error(`auth.hello refused: ${JSON.stringify(hello)}`);
    return opened;
  }
  send(frame: unknown): void {
    this.socket.send(JSON.stringify(frame));
  }
  async next(ms: number): Promise<any> {
    const until = Date.now() + ms;
    while (this.queue.length === 0) {
      if (Date.now() > until) throw new Error("STALE: no frame arrived");
      await new Promise<void>((resolveWait) => {
        this.wake = resolveWait;
        setTimeout(resolveWait, 50);
      });
    }
    return this.queue.shift();
  }
  async until(done: (frame: any) => boolean, ms: number): Promise<any[]> {
    const seen: any[] = [];
    for (;;) {
      const frame = await this.next(ms);
      seen.push(frame);
      if (done(frame)) return seen;
    }
  }
}

function sampleFrames(): Uint8Array[] {
  const samples = float32ToPcm16(decodeWav(new Uint8Array(readFileSync(sample!))));
  const pcm = new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength);
  const padded = new Uint8Array(pcm.length + 32_000); // one second of silence closes the last phrase
  padded.set(pcm);
  const frames: Uint8Array[] = [];
  for (let at = 0; at < padded.length; at += SPEECH_FRAME_BYTES) {
    const part = new Uint8Array(SPEECH_FRAME_BYTES);
    part.set(padded.subarray(at, at + SPEECH_FRAME_BYTES));
    frames.push(part);
  }
  return frames;
}

async function dictate(engine: Engine, token: string, model: string, useGpu: boolean, run: number): Promise<{ phrases: string[]; final: string; events: any[] }> {
  const begun = await call(engine, token, "POST", `${S}/sessions`, { model, run, use_gpu: useGpu });
  if (begun.status !== 200) throw new Error(`session refused: ${begun.status} ${JSON.stringify(begun.json)}`);
  const sessionId = begun.json.data.session_id as string;
  const socket = await Socket.open(engine.url, token);
  socket.send({ id: 1, method: "speech.follow", params: { session_id: sessionId } });
  const seen: any[] = [];
  for (const [seq, bytes] of sampleFrames().entries()) {
    for (let attempt = 0; ; attempt += 1) {
      const id = 1000 * (attempt + 1) + seq;
      socket.send({ id, method: "speech.audio", params: { session_id: sessionId, run, seq, pcm_b64: bytesToBase64(bytes) } });
      const got = await socket.until((reply) => reply.id === id, 120_000);
      seen.push(...got);
      const answer = got[got.length - 1];
      if (answer.error === undefined) break;
      if (answer.error.code !== "speech_backpressure" || attempt > 2000) throw new Error(`speech.audio refused: ${JSON.stringify(answer.error)}`);
      await new Promise((resolveWait) => setTimeout(resolveWait, 50));
    }
  }
  await call(engine, token, "POST", `${S}/sessions/${sessionId}/stop`, { run });
  seen.push(...(await socket.until((got) => got.event?.kind === "ended", 120_000)));
  socket.socket.close();
  const events = seen.filter((got) => got.event !== undefined).map((got) => got.event);
  const final = events.find((event) => event.kind === "final")?.text as string | undefined;
  const errors = events.filter((event) => event.kind === "error");
  if (errors.length > 0) throw new Error(`session error events: ${JSON.stringify(errors)}`);
  return { phrases: events.filter((event) => event.kind === "phrase").map((event) => event.text as string), final: final ?? "", events };
}

const token = `agha_launch_${randomBytes(12).toString("hex")}`;
let engine: Engine | null = null;
try {
  await buildBundle();
  for (const { entry, file } of models) {
    const target = join(data, "speech", "models", entry.revision, entry.fileName);
    if (!existsSync(target)) {
      mkdirSync(dirname(target), { recursive: true });
      copyFileSync(file, target);
      log(`model: copied ${entry.fileName} (${entry.sizeBytes} bytes) into ${target}`);
    }
  }
  engine = await startEngine(token);
  const live = engine;
  const wholeFile = new Uint8Array(readFileSync(sample));
  let run = 0;
  for (const { entry } of models) {
    const model = `local:${entry.id}`;
    for (const useGpu of gpuModes) {
      const label = `${entry.id} gpu=${useGpu ? "on" : "off"}`;
      run += 1;
      // speech.status over the socket: the same method the app calls
      const socket = await Socket.open(live.url, token);
      socket.send({ id: 7, method: "speech.status", params: { model } });
      const before = (await socket.until((reply) => reply.id === 7, 30_000)).pop();
      log(`${label}: speech.status before: ${JSON.stringify(before.result ?? before.error).slice(0, 500)}`);
      const at = performance.now();
      const { phrases, final } = await within(`session ${label}`, 480_000, dictate(live, token, model, useGpu, run));
      log(`${label}: phrases ${JSON.stringify(phrases)}`);
      // a session cuts at pauses: the first words can be heard alone; the session is held to the same WER and to the second half of the phrase
      judge(`session ${label}`, final, (performance.now() - at) / 1000, "what your country can do for you");
      socket.send({ id: 8, method: "speech.status", params: { model } });
      const after = (await socket.until((reply) => reply.id === 8, 30_000)).pop();
      const backend = after.result?.backend ?? after.data?.backend;
      log(`${label}: speech.status after: backend ${JSON.stringify(backend)}`);
      socket.socket.close();
      // the whole file by REST multipart (the transcription route), the engine already loaded
      const form = new FormData();
      form.set("model", model);
      form.set("file", new Blob([wholeFile], { type: "audio/wav" }), "jfk.wav");
      const restAt = performance.now();
      const response = await within(`REST ${label}`, 300_000, fetch(`${live.url}${V1Path.Transcriptions}`, { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: form }));
      const body = (await response.json()) as { text?: string };
      if (response.status !== 200) {
        console.log(`RESULT FAIL REST ${label} status=${response.status} body=${JSON.stringify(body)}`);
        failures.push(`REST ${label}`);
      } else {
        judge(`REST ${label}`, body.text ?? "", (performance.now() - restAt) / 1000);
      }
    }
  }
} catch (error) {
  console.error(`proof stopped: ${error instanceof Error ? error.message : String(error)}`);
  failures.push("stopped");
} finally {
  if (engine !== null) await engine.stop().catch(() => undefined);
  const hostLog = join(data, "speech", "host.log");
  if (existsSync(hostLog)) log(`host.log:\n${readFileSync(hostLog, "utf8").slice(-2000)}`);
  else log("host.log: none (no session failure was logged)");
  if (!args.includes("--keep")) {
    for (const name of readdirSync(join(data, "speech", "models"), { withFileTypes: true })) if (name.isDirectory()) rmSync(join(data, "speech", "models", name.name), { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  }
}
log(failures.length === 0 ? "ALL PASS" : `FAILED: ${failures.join(", ")}`);
process.exit(failures.length === 0 ? 0 : 1);
