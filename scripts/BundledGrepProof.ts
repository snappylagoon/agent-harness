// Proof that history search in grep mode (it scans with `grepScan`, which runs a Worker) works in a BUNDLE, as the packaged app runs it
// (docs/BUNDLE_CONTRACT.md, section "Prove it"). Same approach as CompiledDictationProof.ts.
//
//   bun scripts/BundledGrepProof.ts --kind script|compiled --work <new or empty folder> [--no-workers] [--keep]
//
//   script    the managed desktop's engine: `BuildSidecar --script --minify` of ManagedDesktopEntry.ts, run by a copy of bun.exe
//   compiled  the sidecar: `BuildSidecar --minify` (bun build --compile) of Sidecar.ts
//   --no-workers  builds WITHOUT `--registered-workers` (the state before the registry): the search must then fail loudly, not hang
//
// Everything stays in <work>: a temp data folder, a free port (port 0), a minimal environment. Only the process this script starts is stopped, by pid.
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { randomBytes } from "node:crypto";

const ROOT = resolve(import.meta.dir, "..");
const args = process.argv.slice(2);
const one = (name: string): string | undefined => args.flatMap((a, i) => (a === name ? [args[i + 1]!] : []))[0];
const kind = one("--kind");
const work = one("--work");
if ((kind !== "script" && kind !== "compiled") || work === undefined) {
  console.error("usage: bun scripts/BundledGrepProof.ts --kind script|compiled --work <folder> [--no-workers] [--keep]");
  process.exit(2);
}
const base = resolve(work);
const build = join(base, "build");
const data = join(base, "data");
const started = performance.now();
const log = (line: string): void => console.log(`[grep-proof ${((performance.now() - started) / 1000).toFixed(1)}s] ${line}`);
const exe = process.platform === "win32" ? ".exe" : "";
const workers = args.includes("--no-workers") ? [] : ["--registered-workers"];

function buildBundle(): string {
  mkdirSync(build, { recursive: true });
  const at = performance.now();
  const entry = join(ROOT, kind === "script" ? "apps/agent-harness-api/src/ManagedDesktopEntry.ts" : "apps/agent-harness-api/src/Sidecar.ts");
  const out = join(build, kind === "script" ? "engine.js" : `sidecar${exe}`);
  const flags = kind === "script" ? ["--script"] : [];
  const built = spawnSync(process.execPath, ["--no-install", "--no-env-file", join(ROOT, "scripts/BuildSidecar.ts"), entry, out, ...flags, "--minify", ...workers], { cwd: ROOT, stdio: "inherit", timeout: 600_000 });
  if (built.status !== 0) throw new Error("the bundle did not build");
  log(`build: ${kind} bundle in ${((performance.now() - at) / 1000).toFixed(1)}s; files beside the entry: ${readdirSync(build).join(", ")}`);
  if (kind === "script") {
    for (const name of ["model_labs.yaml", "model_providers.yaml", "system_prompt.md"]) copyFileSync(join(ROOT, "config", name), join(build, name));
    copyFileSync(process.execPath, join(build, `runtime${exe}`));
  }
  return out;
}

async function within<T>(step: string, ms: number, job: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stale = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      console.error(`STALE: ${step}`);
      reject(new Error(`STALE: ${step}`));
    }, ms);
  });
  try {
    return await Promise.race([job, stale]);
  } finally {
    clearTimeout(timer);
  }
}

const token = `agha_launch_${randomBytes(12).toString("hex")}`;
let child: ReturnType<typeof Bun.spawn> | null = null;
let failed = false;
try {
  const out = buildBundle();
  const env: Record<string, string> = { SystemRoot: process.env["SystemRoot"] ?? "C:/Windows", AGENT_HARNESS_DATA_DIR: data, AGENT_HARNESS_LAUNCH_TOKEN: token };
  for (const name of ["APPDATA", "LOCALAPPDATA", "TEMP", "TMP"]) if (process.env[name] !== undefined) env[name] = process.env[name]!;
  const command = kind === "script" ? [join(build, `runtime${exe}`), "--no-env-file", "--no-install", out, "--data", data] : [out, "--data", data];
  child = Bun.spawn(command, { cwd: build, env, stdin: "pipe", stdout: "pipe", stderr: "pipe", windowsHide: true });
  log(`host: pid ${child.pid}`);
  let stderr = "";
  void (async () => {
    for await (const chunk of child!.stderr as ReadableStream<Uint8Array>) stderr += new TextDecoder().decode(chunk);
  })();
  const reader = (child.stdout as ReadableStream<Uint8Array>).getReader();
  let seen = "";
  const url = await within("the host did not print its listening line in 120 s", 120_000, (async () => {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) throw new Error(`the host ended before it listened; stderr: ${stderr}`);
      seen += new TextDecoder().decode(value);
      const line = seen.split("\n").find((candidate) => candidate.includes('"listening"'));
      if (line !== undefined) return (JSON.parse(line) as { url: string }).url;
    }
  })());
  log(`host: listening on ${url}`);
  const call = async (path: string, body: unknown): Promise<{ status: number; json: any }> => {
    const response = await within(path, 60_000, fetch(`${url}/api/v1/harness${path}`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(body) }));
    return { status: response.status, json: await response.json().catch(() => null) };
  };
  const session = await call("/sessions", { title: "grep proof" });
  const sessionId = session.json?.data?.session?.id as string | undefined;
  if (sessionId === undefined) throw new Error(`no session: ${session.status} ${JSON.stringify(session.json)}`);
  // a fact is kept with a turn it came from: run one scripted turn (the consumer set's model is fake:scripted)
  const turn = await call(`/sessions/${sessionId}/turns`, { message: "What time is it?" });
  const turnId = turn.json?.data?.turn?.id as string | undefined;
  if (turnId === undefined) throw new Error(`no turn: ${turn.status} ${JSON.stringify(turn.json)}`);
  for (let tries = 0; ; tries += 1) {
    const got = await within("turn state", 30_000, fetch(`${url}/api/v1/harness/sessions/${sessionId}/turns/${turnId}`, { headers: { Authorization: `Bearer ${token}` } }).then((r) => r.json() as Promise<any>));
    if (["final_answer", "failed"].includes(got?.data?.turn?.state)) break;
    if (tries > 60) throw new Error(`the turn did not end: state ${got?.data?.turn?.state} ${JSON.stringify(got).slice(600, 1500)}`);
    await Bun.sleep(500);
  }
  // history search in grep mode scans the turns of the session with grepScan (the worker)
  const found = await call("/history/search", { mode: "grep", pattern: "wh+at ti+me" });
  const hits = (found.json?.data?.hits ?? []) as unknown[];
  log(`history.search grep "wh+at ti+me": status ${found.status}, ${hits.length} hits, body ${JSON.stringify(found.json).slice(0, 500)}`);
  if (found.status === 200 && hits.length >= 1) console.log(`RESULT PASS history grep search through grepScan returned ${hits.length} match(es)`);
  else {
    console.log(`RESULT FAIL history grep search status=${found.status} hits=${hits.length} body=${JSON.stringify(found.json).slice(0, 400)}`);
    failed = true;
  }
  log(`host stderr so far: ${JSON.stringify(stderr.slice(-600))}`);
} catch (error) {
  console.error(`proof stopped: ${error instanceof Error ? error.message : String(error)}`);
  failed = true;
} finally {
  if (child !== null) {
    try {
      (child.stdin as { end(): void }).end();
    } catch {
      // already closed
    }
    const ended = await Promise.race([child.exited, new Promise<null>((r) => setTimeout(() => r(null), 10_000))]);
    if (ended === null) child.kill();
    await child.exited;
    log(`host: ended (exit ${child.exitCode})`);
  }
  if (!args.includes("--keep")) {
    await Bun.sleep(300);
    if (existsSync(base)) rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  }
}
console.log(failed ? "FAILED" : "ALL PASS");
process.exit(failed ? 1 : 0);
