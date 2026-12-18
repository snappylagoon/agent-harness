/**
 * The real steps of the golden gate (docs/specs/GOLDEN_TESTS_PLAN.md, sections 2 and 5) and the step runner.
 *
 * Pure parts (tested in tests/scripts/GoldenReport.test.ts): the bun output parser, the log classifier (credential and throttle),
 * the cost lines, the discovery of the golden test files. `runCommand` is the only part that spawns: each step writes its output line
 * by line to its own log through `ctx.log`, registers its pid in the ProcessRegistry (named agent-harness-golden-<id>), and kills
 * only its own pid tree when the scheduler aborts it.
 */
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import { ExitCode, LIVE_ENV, LOCK_FILE, acquireLock, releaseLock } from "../Golden";
import type { GoldenArgs, ProcessRegistry, Step, StepContext, StepResult, TestCounts } from "../Golden";
import { DESKTOP_ID, runDesktopCheck } from "./DesktopCheck";

// measured on this machine: tests/app 420 s (Ui.test.tsx alone 392 s), the bdd suite 230 s; each runs next to other steps
export const STATIC_TIMEOUT_MS = 15 * 60 * 1000;
// the bdd suite (460 scenarios, embedded PostgreSQL) takes 230 s alone but was stopped at 900 s (326 scenarios done, 0 failures, log growing) next to five other steps
export const BDD_TIMEOUT_MS = 45 * 60 * 1000;
// `bun run test:unit` (3,765+ tests, the process-tools binding tests take 15 s or more each) passed with 0 failures and a growing log, but ran past 900 s next to other steps; a later run hit 1800 s at about 3,994 tests with the log still growing (tests took 20 to 28 s each under load)
export const UNIT_TIMEOUT_MS = 60 * 60 * 1000;
// the plain `bun test` (11,944 tests, 532 files, LIVE=0) took 1772 s alone on this machine and ran past 1800 s next to other steps, its log growing throughout (the 2 minute stale check still applies)
export const FULL_TIMEOUT_MS = 75 * 60 * 1000;
export const FLAGSHIP_TIMEOUT_MS = 20 * 60 * 1000;
export const LIVE_TIMEOUT_MS = 5 * 60 * 1000;
export const APP_TIMEOUT_MS = 10 * 60 * 1000;
export const FLAGSHIP_ID = "G01";
export const OFFLINE_ID = "G00";
export const SKIP_OLLAMA_ENV = "SKIP_OLLAMA";
/** A live test prints one line per model it paid for: `GOLDEN_COST_USD <model> <usd>`. */
export const COST_LINE = "GOLDEN_COST_USD";
/**
 * `bun test` hides its `(pass)` lines when it detects an AI agent in the environment. The progress counter needs them, so a step's
 * command sees these variables empty, whoever started the run.
 */
export const AGENT_ENV: Record<string, string> = { AI_AGENT: "", CLAUDECODE: "" };

// ---------------------------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------------------------

/** The totals of a `bun test` run: the last `N pass`, `N fail`, `N skip` lines (bun prints them once, at the end). */
export function parseBunCounts(text: string): TestCounts {
  const last = (word: string): number => {
    let found = 0;
    for (const m of text.matchAll(new RegExp(String.raw`^\s*(\d+)\s+${word}\b`, "gm"))) found = parseInt(m[1] as string, 10);
    return found;
  };
  return { passed: last("pass"), failed: last("fail"), skipped: last("skip") };
}

export type LogClass = "credentials" | "throttle" | "none";

const CREDENTIAL_LOG = /ExpiredToken(Exception)?|CredentialsProviderError|SSO token/i;
const THROTTLE_LOG = /ThrottlingException|Throttling|\b429\b/;

/** Credentials win over a throttle: they are a precondition (exit 2), never retried. */
export function classifyLog(text: string): LogClass {
  if (CREDENTIAL_LOG.test(text)) return "credentials";
  return THROTTLE_LOG.test(text) ? "throttle" : "none";
}

/** The `GOLDEN_COST_USD <model> <usd>` lines of a log, summed per model. */
export function parseCosts(text: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const m of text.matchAll(new RegExp(String.raw`^\s*${COST_LINE}\s+(\S+)\s+([0-9]*\.?[0-9]+(?:[eE][-+]?\d+)?)\s*$`, "gm"))) {
    out[m[1] as string] = (out[m[1] as string] ?? 0) + Number(m[2]);
  }
  return out;
}

export type GoldenFile = { path: string; text: string };
export type GoldenKind = "offline" | "live" | "app";
/** `name` is the unique step id; `ids` are the golden ids the file answers to. */
export type GoldenFileInfo = { path: string; name: string; ids: string[]; kind: GoldenKind; alone: boolean; advisory: boolean };

const ID_PATTERN = /\bid:\s*"(G\d{2}[a-z]?)"/g;
const COMMENT_ID = /\b(G\d{2}[a-z]?)\s*\((?:offline|tier app)/;

/** What a `*.golden.test.ts` file declares, read from its text: ids, tier, `lane: "alone"` and `advisory: true`. */
export function classifyGoldenFile(file: GoldenFile): GoldenFileInfo {
  const ids = [...new Set([...file.text.matchAll(ID_PATTERN)].map((m) => m[1] as string))];
  const base = (file.path.split("/").pop() as string).replace(/\.golden\.test\.ts$/, "");
  const kind: GoldenKind = /\bG\d{2}[a-z]?\s*\(offline\b/.test(file.text) ? "offline" : /tier app|tier:\s*"app"/.test(file.text) ? "app" : "live";
  const commentId = COMMENT_ID.exec(file.text)?.[1];
  const named = ids.length === 0;
  const all = named ? [commentId ?? base] : ids;
  return {
    path: file.path,
    // a file without a manifest id shares its comment id with its siblings (G30), so its step name adds the file name
    name: named && commentId ? `${commentId}-${base}` : (all[0] as string),
    ids: all,
    kind,
    alone: /lane:\s*"alone"/.test(file.text),
    advisory: /advisory:\s*true/.test(file.text),
  };
}

/** The directory names that keep one live test away from another: its own temp dir, data dir and files. */
export function isolationEnv(dir: string): Record<string, string> {
  return {
    TMPDIR: dir,
    TEMP: dir,
    TMP: dir,
    AGENT_HARNESS_DATA_DIR: join(dir, "data"),
    AGENT_HARNESS_FILES_DIR: join(dir, "files"),
    AGENT_HARNESS_TRACE_DIR: join(dir, "trace"),
    AGENT_HARNESS_WORKSPACES_DIR: join(dir, "workspaces"),
  };
}

// ---------------------------------------------------------------------------------------------
// Spawning
// ---------------------------------------------------------------------------------------------

/** Stops a process tree by pid (never by image name). */
export function killTree(pid: number): void {
  try {
    if (process.platform === "win32") Bun.spawnSync(["taskkill", "/PID", String(pid), "/T", "/F"], { stdout: "ignore", stderr: "ignore" });
    else process.kill(pid, "SIGKILL");
  } catch {
    // already gone
  }
}

type Ran = { exitCode: number; text: string };

async function pump(stream: ReadableStream<Uint8Array>, onLine: (line: string) => void, keep: string[]): Promise<void> {
  const decoder = new TextDecoder();
  let rest = "";
  const flush = (chunk: string): void => {
    rest += chunk;
    const parts = rest.split(/\r?\n/);
    rest = parts.pop() as string;
    for (const line of parts) {
      keep.push(line);
      onLine(line);
    }
  };
  for await (const chunk of stream) flush(decoder.decode(chunk, { stream: true }));
  flush(`${decoder.decode()}`);
  if (rest !== "") {
    keep.push(rest);
    onLine(rest);
  }
}

async function runCommand(ctx: StepContext, registry: ProcessRegistry, argv: readonly string[], env: Record<string, string>, cwd: string): Promise<Ran> {
  const [first, ...rest] = argv as [string, ...string[]];
  const command = first === "bun" ? process.execPath : first;
  const child = Bun.spawn([command, ...rest], { cwd, env: { ...process.env, ...AGENT_ENV, ...env }, stdout: "pipe", stderr: "pipe", stdin: "ignore" });
  registry.add(child.pid, ctx.id);
  const stop = (): void => killTree(child.pid);
  if (ctx.signal.aborted) stop();
  else ctx.signal.addEventListener("abort", stop, { once: true });
  const lines: string[] = [];
  try {
    await Promise.all([pump(child.stdout, ctx.log, lines), pump(child.stderr, ctx.log, lines)]);
    const exitCode = await child.exited;
    return { exitCode, text: lines.join("\n") };
  } finally {
    ctx.signal.removeEventListener("abort", stop);
    registry.remove(child.pid);
  }
}

export type CommandSpec = { argv: readonly string[]; env: Record<string, string>; cwd: string; live: boolean; registry: ProcessRegistry };

/**
 * Runs one command step. Exit 0 is PASS. A credential error is PRECONDITION (never retried); a provider throttle on a live step
 * retries once and the result says so; everything else is FAIL.
 */
export async function runCommandStep(ctx: StepContext, spec: CommandSpec): Promise<StepResult> {
  let ran = await runCommand(ctx, spec.registry, spec.argv, spec.env, spec.cwd);
  let retried = false;
  if (ran.exitCode !== 0 && spec.live && !ctx.signal.aborted && classifyLog(ran.text) === "throttle") {
    ctx.log("RETRY: provider throttle, running the step once more");
    retried = true;
    ran = await runCommand(ctx, spec.registry, spec.argv, spec.env, spec.cwd);
  }
  const tests = parseBunCounts(ran.text);
  const usdPerModel = parseCosts(ran.text);
  const usd = Object.values(usdPerModel).reduce((a, b) => a + b, 0);
  const base = { tests, usd, usdPerModel, retried: retried || undefined };
  if (ran.exitCode === 0) return { status: "PASS", ...base };
  if (classifyLog(ran.text) === "credentials") return { status: "PRECONDITION", reason: "credentials: run `aws sso login --profile apex-dev`", ...base };
  return { status: "FAIL", reason: `exit ${ran.exitCode}`, ...base };
}

// ---------------------------------------------------------------------------------------------
// Discovery and the step list
// ---------------------------------------------------------------------------------------------

/** The golden test files under `root` (forward-slash paths, sorted): `tests/golden/**` and the golden runner's own tests. */
export function discoverGolden(root: string): { golden: GoldenFile[]; helpers: string[] } {
  const golden: GoldenFile[] = [];
  const helpers: string[] = [];
  for (const path of [...new Bun.Glob("tests/golden/**/*.test.ts").scanSync({ cwd: root })].map((p) => p.replaceAll("\\", "/")).sort()) {
    if (path.endsWith(".golden.test.ts")) golden.push({ path, text: readFileSync(join(root, path), "utf-8") });
    else helpers.push(path);
  }
  return { golden, helpers };
}

export const RUNNER_TESTS: readonly string[] = [
  "tests/scripts/Golden.test.ts",
  "tests/scripts/GoldenReport.test.ts",
  "tests/scripts/GoldenProgress.test.ts",
  "tests/scripts/DesktopCheck.test.ts",
  "tests/scripts/StopStaleDesktop.test.ts",
  "tests/scripts/DevPort.test.ts",
];

export const STATIC_COMMANDS: readonly { id: string; argv: readonly string[] }[] = [
  { id: `${OFFLINE_ID}-guards`, argv: ["bun", "run", "test:guards"] },
  { id: `${OFFLINE_ID}-docs`, argv: ["bun", "run", "docs:check"] },
  { id: `${OFFLINE_ID}-typecheck`, argv: ["bun", "run", "typecheck"] },
  { id: `${OFFLINE_ID}-unit`, argv: ["bun", "run", "test:unit"] },
  { id: `${OFFLINE_ID}-bdd`, argv: ["bun", "run", "bdd"] },
  { id: `${OFFLINE_ID}-app`, argv: ["bun", "run", "app:test"] },
];

export type StepsOptions = { args: Pick<GoldenArgs, "skipOllama">; registry: ProcessRegistry; root: string; files?: { golden: GoldenFile[]; helpers: string[] } };

/** Every step of the gate; `selectSteps` narrows the list by tier, `--only` and `--skip-live`. */
export function buildSteps(options: StepsOptions): Step[] {
  const { registry } = options;
  const root = resolve(options.root);
  const found = options.files ?? discoverGolden(root);
  // the fast tier needs nothing and is free: LIVE of the caller's shell must not reach it, or the full `bun test` runs the live bdd suite (255 scenarios, Ollama included)
  const baseEnv: Record<string, string> = { LIVE: "0", ...(options.args.skipOllama ? { [SKIP_OLLAMA_ENV]: "1" } : {}) };
  const command = (id: string, argv: readonly string[], env: Record<string, string>, live: boolean): ((ctx: StepContext) => Promise<StepResult>) => {
    return (ctx) => {
      if (live) {
        // Own temp dir and data dirs under the report dir: two live steps never share a file.
        const dir = join(resolve(dirname(ctx.logPath)), "work", id);
        for (const sub of ["", "data", "files", "trace", "workspaces"]) mkdirSync(join(dir, sub), { recursive: true });
        return runCommandStep(ctx, { argv, env: { ...env, ...isolationEnv(dir) }, cwd: root, live, registry });
      }
      return runCommandStep(ctx, { argv, env, cwd: root, live, registry });
    };
  };
  const bunTest = (files: readonly string[]): string[] => ["bun", "test", "--timeout=60000", ...files];
  const steps: Step[] = [];

  for (const { id, argv } of STATIC_COMMANDS) {
    const timeoutMs = id === `${OFFLINE_ID}-unit` ? UNIT_TIMEOUT_MS : id === `${OFFLINE_ID}-bdd` ? BDD_TIMEOUT_MS : STATIC_TIMEOUT_MS;
    steps.push({ id, tier: "fast", lane: "static", command: argv.join(" "), timeoutMs, run: command(id, argv, baseEnv, false) });
  }
  const helperArgv = bunTest([...found.helpers, ...RUNNER_TESTS]);
  steps.push({ id: `${OFFLINE_ID}-golden`, tier: "fast", lane: "static", command: helperArgv.join(" "), timeoutMs: STATIC_TIMEOUT_MS, run: command(`${OFFLINE_ID}-golden`, helperArgv, baseEnv, false) });

  const infos = found.golden.map(classifyGoldenFile);
  for (const info of infos.filter((i) => i.kind === "offline")) {
    const id = info.name;
    const argv = bunTest([info.path]);
    steps.push({ id, covers: info.ids, tier: "fast", lane: "static", command: argv.join(" "), timeoutMs: STATIC_TIMEOUT_MS, run: command(id, argv, baseEnv, false) });
  }

  // `bun run test` keeps tests/app/Ui.test.tsx in its own process (run in a shared one it fails by the hundred, see tests/app/Dom.ts)
  const fullArgv = ["bun", "run", "test"];
  steps.push({ id: `${OFFLINE_ID}-full`, tier: "fast", lane: "full", command: fullArgv.join(" "), timeoutMs: FULL_TIMEOUT_MS, run: command(`${OFFLINE_ID}-full`, fullArgv, baseEnv, false) });

  for (const info of infos.filter((i) => i.kind === "live")) {
    const id = info.name;
    const argv = bunTest([info.path]);
    const env = { ...baseEnv, ...LIVE_ENV };
    steps.push({
      id,
      covers: info.ids,
      tier: "live",
      lane: "live",
      alone: info.alone,
      advisory: info.advisory,
      command: `${argv.join(" ")} (LIVE=1)`,
      timeoutMs: info.ids.includes(FLAGSHIP_ID) ? FLAGSHIP_TIMEOUT_MS : LIVE_TIMEOUT_MS,
      run: command(id, argv, env, true),
    });
  }

  for (const info of infos.filter((i) => i.kind === "app")) {
    const id = info.name;
    const argv = bunTest([info.path]);
    steps.push({ id, covers: info.ids, tier: "app", lane: "app", alone: true, command: argv.join(" "), timeoutMs: LIVE_TIMEOUT_MS, run: command(id, argv, baseEnv, false) });
  }
  steps.push({ id: DESKTOP_ID, tier: "app", lane: "app", alone: true, command: "runDesktopCheck (bun run app:desktop, isolated)", timeoutMs: APP_TIMEOUT_MS, run: desktopStep });
  return steps;
}

const EXIT_STATUS: Record<number, StepResult["status"]> = { [ExitCode.Pass]: "PASS", [ExitCode.Precondition]: "PRECONDITION", [ExitCode.Stale]: "STALE" };

/** G51 runs in this process. The check takes the lock itself, so the runner's lock is handed over for the duration and taken back. */
async function desktopStep(ctx: StepContext): Promise<StepResult> {
  releaseLock(LOCK_FILE);
  try {
    const code = await runDesktopCheck(ctx.log, ctx.log);
    const status = EXIT_STATUS[code] ?? "FAIL";
    return status === "PASS" ? { status } : { status, reason: `exit ${code}` };
  } finally {
    acquireLock(LOCK_FILE);
  }
}
