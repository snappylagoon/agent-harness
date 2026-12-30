import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import { ExitCode, LIVE_ENV, LOCK_FILE, acquireLock, releaseLock } from "../Golden";
import type { GoldenArgs, ProcessRegistry, Step, StepContext, StepResult, TestCounts } from "../Golden";
import { goldenBunCommand } from "./BunCommand";
import { runAppSuite } from "./AppShardRun";
import { DESKTOP_ID, runDesktopCheck } from "./DesktopCheck";

export const STATIC_TIMEOUT_MS = 15 * 60 * 1000;
export const BDD_TIMEOUT_MS = 45 * 60 * 1000;
export const APP_SUITE_TIMEOUT_MS = 30 * 60 * 1000;
export const UNIT_TIMEOUT_MS = 60 * 60 * 1000;
export const FULL_TIMEOUT_MS = 75 * 60 * 1000;
export const FLAGSHIP_TIMEOUT_MS = 20 * 60 * 1000;
export const LIVE_TIMEOUT_MS = 5 * 60 * 1000;
export const APP_TIMEOUT_MS = 10 * 60 * 1000;
export const FLAGSHIP_ID = "G01";
export const OFFLINE_ID = "G00";
export const SKIP_OLLAMA_ENV = "SKIP_OLLAMA";
export const COST_LINE = "GOLDEN_COST_USD";
export const AGENT_ENV: Record<string, string> = { AI_AGENT: "", CLAUDECODE: "" };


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

export function classifyLog(text: string): LogClass {
  // Bun result headings name tests, including tests of credential failures.
  // Only diagnostic lines may trigger credential preconditions or retries.
  const diagnostics = text.split(/\r?\n/).filter((line) =>
    !/^\s*\((?:pass|fail|skip|todo)\)\s/.test(line.replace(/\x1b\[[0-9;]*m/g, "")),
  ).join("\n");
  if (CREDENTIAL_LOG.test(diagnostics)) return "credentials";
  return THROTTLE_LOG.test(diagnostics) ? "throttle" : "none";
}

export function parseCosts(text: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const m of text.matchAll(new RegExp(String.raw`^\s*${COST_LINE}\s+(\S+)\s+([0-9]*\.?[0-9]+(?:[eE][-+]?\d+)?)\s*$`, "gm"))) {
    out[m[1] as string] = (out[m[1] as string] ?? 0) + Number(m[2]);
  }
  return out;
}

export type GoldenFile = { path: string; text: string };
export type GoldenKind = "offline" | "live" | "app";
export type GoldenFileInfo = { path: string; name: string; ids: string[]; kind: GoldenKind; alone: boolean; advisory: boolean };

const ID_PATTERN = /\bid:\s*"(G\d{2}[a-z]?)"/g;
const COMMENT_ID = /\b(G\d{2}[a-z]?)\s*\((?:offline|tier app)/;

export function classifyGoldenFile(file: GoldenFile): GoldenFileInfo {
  const ids = [...new Set([...file.text.matchAll(ID_PATTERN)].map((m) => m[1] as string))];
  const base = (file.path.split("/").pop() as string).replace(/\.golden\.test\.ts$/, "");
  const kind: GoldenKind = /\bG\d{2}[a-z]?\s*\(offline\b/.test(file.text) ? "offline" : /tier app|tier:\s*"app"/.test(file.text) ? "app" : "live";
  const commentId = COMMENT_ID.exec(file.text)?.[1];
  const named = ids.length === 0;
  const all = named ? [commentId ?? base] : ids;
  return {
    path: file.path,
    name: named && commentId ? `${commentId}-${base}` : (all[0] as string),
    ids: all,
    kind,
    alone: /lane:\s*"alone"/.test(file.text),
    advisory: /advisory:\s*true/.test(file.text),
  };
}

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


export function killTree(pid: number): void {
  if (process.platform === "win32") {
    const result = Bun.spawnSync(["taskkill", "/PID", String(pid), "/T", "/F"], { stdout: "ignore", stderr: "pipe", timeout: 5000 });
    if (result.exitCode !== 0) throw new Error(`taskkill failed for owned process ${pid}: exit ${result.exitCode}; ${new TextDecoder().decode(result.stderr).slice(0, 1000)}`);
  } else {
    try { process.kill(pid, "SIGKILL"); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error; }
  }
}

type Ran = { exitCode: number; text: string; cleanupFailure?: string };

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

async function runCommand(ctx: StepContext, registry: ProcessRegistry, argv: readonly string[], env: Record<string, string>, cwd: string, live: boolean): Promise<Ran> {
  const [first, ...rest] = goldenBunCommand(argv, live) as [string, ...string[]];
  const command = first === "bun" ? process.execPath : first;
  const child = Bun.spawn([command, ...rest], { cwd, env: { ...process.env, ...AGENT_ENV, ...env }, stdout: "pipe", stderr: "pipe", stdin: "ignore" });
  registry.add(child.pid, ctx.id);
  let cleanupFailure: string | undefined;
  const stop = (): void => {
    try { killTree(child.pid); }
    catch (error) { cleanupFailure = String(error); ctx.log(`CLEANUP FAILED: ${cleanupFailure}`); }
  };
  if (ctx.signal.aborted) stop();
  else ctx.signal.addEventListener("abort", stop, { once: true });
  const lines: string[] = [];
  try {
    await Promise.all([pump(child.stdout, ctx.log, lines), pump(child.stderr, ctx.log, lines)]);
    const exitCode = await child.exited;
    return { exitCode: cleanupFailure ? 1 : exitCode, cleanupFailure, text: [...lines, ...(cleanupFailure ? [cleanupFailure] : [])].join("\n") };
  } finally {
    ctx.signal.removeEventListener("abort", stop);
    registry.remove(child.pid);
  }
}

export type CommandSpec = { argv: readonly string[]; env: Record<string, string>; cwd: string; live: boolean; registry: ProcessRegistry };

export async function runCommandStep(ctx: StepContext, spec: CommandSpec): Promise<StepResult> {
  let ran = await runCommand(ctx, spec.registry, spec.argv, spec.env, spec.cwd, spec.live);
  let retried = false;
  if (ran.exitCode !== 0 && spec.live && !ctx.signal.aborted && classifyLog(ran.text) === "throttle") {
    ctx.log("RETRY: provider throttle, running the step once more");
    retried = true;
    ran = await runCommand(ctx, spec.registry, spec.argv, spec.env, spec.cwd, spec.live);
  }
  const tests = parseBunCounts(ran.text);
  const usdPerModel = parseCosts(ran.text);
  const usd = Object.values(usdPerModel).reduce((a, b) => a + b, 0);
  const base = { tests, usd, usdPerModel, retried: retried || undefined };
  if (ran.cleanupFailure !== undefined) return { status: "FAIL", reason: ran.cleanupFailure, ...base };
  if (ran.exitCode === 0) return { status: "PASS", ...base };
  if (spec.live && classifyLog(ran.text) === "credentials") return { status: "PRECONDITION", reason: "credentials: run `aws sso login --profile root-dev`", ...base };
  return { status: "FAIL", reason: `exit ${ran.exitCode}`, ...base };
}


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
  "tests/scripts/GoldenAppShards.test.ts",
  "tests/scripts/GoldenAppProcess.test.ts",
  "tests/scripts/GoldenReport.test.ts",
  "tests/scripts/GoldenProgress.test.ts",
  "tests/scripts/DesktopCheck.test.ts",
  "tests/scripts/StopStaleDesktop.test.ts",
  "tests/scripts/StressDesktopRamp.test.ts",
  "tests/scripts/DevPort.test.ts",
];

export const STATIC_COMMANDS: readonly { id: string; argv: readonly string[]; isolated?: boolean }[] = [
  { id: `${OFFLINE_ID}-guards`, argv: ["bun", "run", "test:guards"] },
  { id: `${OFFLINE_ID}-docs`, argv: ["bun", "run", "docs:check"] },
  { id: `${OFFLINE_ID}-typecheck`, argv: ["bun", "run", "typecheck"] },
  { id: `${OFFLINE_ID}-unit`, argv: ["bun", "run", "test:unit"] },
  { id: `${OFFLINE_ID}-bdd`, argv: ["bun", "run", "bdd"] },
  { id: `${OFFLINE_ID}-app`, argv: ["bun", "test", "--timeout=60000", "tests/app"] },
  {
    id: `${OFFLINE_ID}-host-smoke`,
    argv: ["bun", "test", "--timeout=60000", "tests/golden/host/Cli.golden.test.ts", "tests/golden/host/Api.golden.test.ts"],
    isolated: true,
  },
];

export type StepsOptions = { args: Pick<GoldenArgs, "skipOllama">; registry: ProcessRegistry; root: string; files?: { golden: GoldenFile[]; helpers: string[] } };

export function buildSteps(options: StepsOptions): Step[] {
  const { registry } = options;
  const root = resolve(options.root);
  const found = options.files ?? discoverGolden(root);
  const baseEnv: Record<string, string> = { LIVE: "0", ...(options.args.skipOllama ? { [SKIP_OLLAMA_ENV]: "1" } : {}) };
  const command = (id: string, argv: readonly string[], env: Record<string, string>, live: boolean, isolated = live): ((ctx: StepContext) => Promise<StepResult>) => {
    return (ctx) => {
      if (isolated) {
        const dir = join(resolve(dirname(ctx.logPath)), "work", id);
        for (const sub of ["", "data", "files", "trace", "workspaces"]) mkdirSync(join(dir, sub), { recursive: true });
        return runCommandStep(ctx, { argv, env: { ...env, ...isolationEnv(dir) }, cwd: root, live, registry });
      }
      return runCommandStep(ctx, { argv, env, cwd: root, live, registry });
    };
  };
  const bunTest = (files: readonly string[], live = false): string[] => goldenBunCommand(["bun", "test", "--timeout=60000", ...files], live);
  const steps: Step[] = [];

  for (const { id, argv: rawArgv, isolated } of STATIC_COMMANDS) {
    const argv = goldenBunCommand(rawArgv, false);
    const timeoutMs = id === `${OFFLINE_ID}-unit` ? UNIT_TIMEOUT_MS : id === `${OFFLINE_ID}-bdd` ? BDD_TIMEOUT_MS : id === `${OFFLINE_ID}-app` ? APP_SUITE_TIMEOUT_MS : STATIC_TIMEOUT_MS;
    steps.push({ id, tier: "fast", lane: "static", command: argv.join(" ") + (id === `${OFFLINE_ID}-app` ? " (sequential shards of at most 8 files; Ui/AutomationUi/AutomationHostUi solo)" : ""), timeoutMs, alone: id === `${OFFLINE_ID}-app`, settlesOnAbort: id === `${OFFLINE_ID}-app`,
      run: id === `${OFFLINE_ID}-app`
        ? (ctx) => runAppSuite(ctx, root, registry, baseEnv)
        : command(id, argv, baseEnv, false, isolated === true) });
  }
  const helperArgv = bunTest([...found.helpers, ...RUNNER_TESTS]);
  steps.push({ id: `${OFFLINE_ID}-golden`, tier: "fast", lane: "static", command: helperArgv.join(" "), timeoutMs: STATIC_TIMEOUT_MS, run: command(`${OFFLINE_ID}-golden`, helperArgv, baseEnv, false) });

  const infos = found.golden.map(classifyGoldenFile);
  for (const info of infos.filter((i) => i.kind === "offline")) {
    const id = info.name;
    const argv = bunTest([info.path]);
    steps.push({ id, covers: info.ids, tier: "fast", lane: "static", command: argv.join(" "), timeoutMs: STATIC_TIMEOUT_MS, run: command(id, argv, baseEnv, false) });
  }

  const fullArgv = goldenBunCommand(["bun", "run", "test"], false);
  steps.push({ id: `${OFFLINE_ID}-full`, tier: "fast", lane: "full", command: fullArgv.join(" "), timeoutMs: FULL_TIMEOUT_MS, run: command(`${OFFLINE_ID}-full`, fullArgv, baseEnv, false) });

  for (const info of infos.filter((i) => i.kind === "live")) {
    const id = info.name;
    const argv = bunTest([info.path], true);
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
    steps.push({ id, covers: info.ids, tier: "app", lane: "app", alone: true, advisory: info.advisory, command: argv.join(" "), timeoutMs: LIVE_TIMEOUT_MS, run: command(id, argv, baseEnv, false) });
  }
  steps.push({ id: DESKTOP_ID, tier: "app", lane: "app", alone: true, command: "runDesktopCheck (bun run app:desktop, isolated)", timeoutMs: APP_TIMEOUT_MS, run: desktopStep });
  return steps;
}

const EXIT_STATUS: Record<number, StepResult["status"]> = { [ExitCode.Pass]: "PASS", [ExitCode.Precondition]: "PRECONDITION", [ExitCode.Stale]: "STALE" };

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
