/**
 * G51, the desktop clean start (docs/specs/GOLDEN_TESTS_PLAN.md, section 4): `bun run app:desktop` starts in an isolated instance
 * (its own TAURI_CONFIG identifier, Vite port and WebView2 debugging port, its own data dir and sidecar.log), the engine comes up,
 * and neither the sidecar log nor the webview console has an error. It must run from a separate worktree: `preapp:desktop` stops this
 * checkout's own app. The runner stops only the pid it spawned (tree kill by pid, never by image name) and touches no other process.
 *
 * The pure parts (scans, readiness, overlay) are unit tested in tests/scripts/DesktopCheck.test.ts. `runDesktopCheck` is app-lane only
 * and is never run by the tests.
 */
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { HARNESS_NAME } from "@agent-harness/core/Identity";

import { DEV_PORT_VARIABLE, tauriDevOverlay } from "../../apps/agent-harness-app/DevPort";
import { ExitCode, LOCK_FILE, ProcessRegistry, acquireLock, printStale, releaseLock, staleOf, unallowed } from "../Golden";
import type { ExitCodeValue } from "../Golden";
import { staleOf as stalePidsOf } from "../StopStaleDesktop";
import { connectCdp, findPage } from "./Cdp";
import { parseListening } from "./SpawnSidecar";
import type { Listening } from "./SpawnSidecar";

export const DESKTOP_ID = "G51";
export const COLD_TIMEOUT_MS = 300_000;
export const WARM_TIMEOUT_MS = 240_000;
export const SETTLE_MS = 5_000;

export const SIDECAR_ERROR_PATTERN = /error|warn|panic|ECONNREFUSED|Access is denied|EADDRINUSE/i;
/** The known SQLITE_BUSY race: only this text is allowed in the sidecar log. */
export const SIDECAR_ALLOW: readonly string[] = ["busy"];
const SIDECAR_PREFIX = "api:";
const SIDECAR_LEVELS: readonly string[] = ["warn", "error"];

function levelOf(line: string): string | undefined {
  try {
    const value = JSON.parse(line) as { level?: unknown } | null;
    return typeof value?.level === "string" ? value.level : undefined;
  } catch {
    return undefined;
  }
}

/** The sidecar lines (the `api:` prefix, or a JSON line with a warn or error level) that are errors and not allow-listed. Other lines are not the sidecar's. */
export function scanSidecarLog(lines: readonly string[], allow: readonly (RegExp | string)[] = SIDECAR_ALLOW): string[] {
  const failing = lines.filter((line) => {
    const level = levelOf(line);
    const badLevel = level !== undefined && SIDECAR_LEVELS.includes(level);
    return (line.startsWith(SIDECAR_PREFIX) || badLevel) && (badLevel || SIDECAR_ERROR_PATTERN.test(line));
  });
  return unallowed(failing, allow);
}

export const TERMINAL_FAILURES: readonly RegExp[] = [/Access is denied \(os error 5\)/, /panicked/, /error: could not compile|failed to run custom build command/i];

export type TerminalScan = { failures: string[]; cargoWarnings: number; viteLines: number };

/** The `tauri dev` terminal log: fails only on a locked exe, a panic or a failed cargo build; cargo warnings and Vite lines are counted. */
export function scanTerminalLog(lines: readonly string[]): TerminalScan {
  const failures = lines.filter((line) => TERMINAL_FAILURES.some((pattern) => pattern.test(line)));
  return {
    failures,
    cargoWarnings: lines.filter((line) => /^\s*warning:/.test(line)).length,
    viteLines: lines.filter((line) => /vite/i.test(line)).length,
  };
}

export type Readiness = { finished: boolean; listening: Listening | undefined };

/** Whether cargo printed `Finished` and the sidecar its `listening` line. */
export function parseReadiness(lines: readonly string[]): Readiness {
  let listening: Listening | undefined;
  for (const line of lines) listening ??= parseListening(line.trim());
  return { finished: lines.some((line) => /^\s*Finished\b/.test(line)), listening };
}

export function identifierOf(id: string): string {
  return `com.agentharness.desktop.gate${id.toLowerCase()}`;
}

/** The TAURI_CONFIG overlay (a JSON merge patch): its own identifier (data dir, WebView2 profile) and the dev port in `devUrl` and `devCsp`. */
export function buildOverlay(id: string, port: number): { identifier: string; build: { devUrl: string }; app: { security: { devCsp: string } } } {
  return { identifier: identifierOf(id), ...tauriDevOverlay(port) };
}

/** A port nobody listens on now. */
export async function freePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      server.close(() => resolvePort(port));
    });
  });
}

// ---------------------------------------------------------------------------------------------
// The impure runner (app lane, never run by the tests)
// ---------------------------------------------------------------------------------------------

const ROOT = resolve(import.meta.dir, "..", "..");
const APP_DIR = join(ROOT, "apps", `${HARNESS_NAME}-app`);
const TARGET_DEBUG = join(APP_DIR, "src-tauri", "target", "debug");
const SIDECAR_EXE = `${HARNESS_NAME}-api.exe`;
const POLL_MS = 2_000;

function killTree(pid: number): void {
  // by pid only: never by image name
  if (process.platform === "win32") Bun.spawnSync(["taskkill", "/PID", String(pid), "/T", "/F"], { stdout: "ignore", stderr: "ignore" });
  else process.kill(pid, "SIGKILL");
}

function readLines(path: string): string[] {
  try {
    return readFileSync(path, "utf8").split(/\r?\n/);
  } catch {
    return [];
  }
}

function tool(command: string[]): boolean {
  try {
    return Bun.spawnSync(command, { cwd: ROOT, stdout: "ignore", stderr: "ignore" }).exitCode === 0;
  } catch {
    return false;
  }
}

type Running = Parameters<typeof stalePidsOf>[0][number];

/** This checkout's sidecar exe still running (Windows: by path in this build folder). */
function sidecarStillRunning(): boolean {
  if (process.platform !== "win32") return false;
  const script = "Get-CimInstance Win32_Process | Select-Object @{n='id';e={[int]$_.ProcessId}},@{n='name';e={$_.Name}},@{n='path';e={$_.ExecutablePath}},@{n='command';e={$_.CommandLine}} | ConvertTo-Json -Compress";
  const out = Bun.spawnSync(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", script], { stdout: "pipe", stderr: "ignore" });
  const text = out.stdout.toString().trim();
  if (text === "") return false;
  const parsed = JSON.parse(text) as Running | Running[];
  const running = Array.isArray(parsed) ? parsed : [parsed];
  return stalePidsOf(running, ROOT).some((one) => one.name.toLowerCase() === SIDECAR_EXE);
}

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

/** Page text of the app once it shows the engine is up: not empty, and not the failed screen. */
const BOOT_EXPRESSION = "document.body ? document.body.innerText : ''";
function bootReady(text: unknown): boolean {
  return typeof text === "string" && text.trim() !== "" && !/Try again|failed/i.test(text);
}

export async function runDesktopCheck(log: (line: string) => void = console.log, error: (line: string) => void = console.error): Promise<ExitCodeValue> {
  if (!tool(["cargo", "--version"])) {
    error("precondition: `cargo --version` failed");
    return ExitCode.Precondition;
  }
  if (!tool(["bun", "run", "--cwd", "apps/agent-harness-app", "tauri", "--version"])) {
    error("precondition: `bun run --cwd apps/agent-harness-app tauri --version` failed");
    return ExitCode.Precondition;
  }
  const lock = join(ROOT, LOCK_FILE);
  if (!acquireLock(lock)) {
    error(`precondition: ${LOCK_FILE} exists, another gate is running`);
    return ExitCode.Precondition;
  }

  const name = ProcessRegistry.nameOf(DESKTOP_ID);
  const identifier = identifierOf(DESKTOP_ID);
  const workDir = mkdtempSync(join(tmpdir(), `${name}-`));
  const sidecarLog = join(workDir, "sidecar.log");
  const terminalLog = join(workDir, "terminal.log");
  const profiles = [process.env.APPDATA, process.env.LOCALAPPDATA].filter((dir): dir is string => dir !== undefined && dir !== "").map((dir) => join(dir, identifier));
  const cold = !existsSync(join(TARGET_DEBUG, `${HARNESS_NAME}-app.exe`));
  const timeoutMs = cold ? COLD_TIMEOUT_MS : WARM_TIMEOUT_MS;
  const registry = new ProcessRegistry();
  const failures: string[] = [];
  let cdp: Awaited<ReturnType<typeof connectCdp>> | undefined;
  let terminalFd: number | undefined;
  try {
    const vitePort = await freePort();
    const debugPort = await freePort();
    terminalFd = openSync(terminalLog, "a");
    const started = Date.now();
    log(`${name}: starting bun run app:desktop (${cold ? "cold" : "warm"}, timeout ${timeoutMs / 1000} s, vite ${vitePort}, cdp ${debugPort}); logs in ${workDir}`);
    // The overlay goes in as `--config`: the Tauri CLI decides where to wait for the dev server from its own config and `--config`, and never reads
    // `TAURI_CONFIG` (that variable only reaches the Rust build), so with the variable alone it waited for 1420 for ever while Vite listened on `vitePort`.
    const overlayFile = join(workDir, "tauri-overlay.json");
    writeFileSync(overlayFile, JSON.stringify(buildOverlay(DESKTOP_ID, vitePort)));
    const child = Bun.spawn(["bun", "run", "app:desktop", "--config", overlayFile], {
      cwd: ROOT,
      stdin: "ignore",
      stdout: terminalFd,
      stderr: terminalFd,
      env: {
        ...process.env,
        [DEV_PORT_VARIABLE]: String(vitePort),
        TAURI_CONFIG: JSON.stringify(buildOverlay(DESKTOP_ID, vitePort)),
        WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${debugPort}`,
        AGENT_HARNESS_LOG_FILE: sidecarLog,
      },
    });
    registry.add(child.pid, DESKTOP_ID);
    let exited = false;
    void child.exited.then(() => (exited = true));

    let lastGrowth = Date.now();
    let lastSize = 0;
    let ready = false;
    let listening: Listening | undefined;
    while (Date.now() - started < timeoutMs) {
      await sleep(POLL_MS);
      const size = existsSync(terminalLog) ? statSync(terminalLog).size : 0;
      if (size !== lastSize) {
        lastGrowth = Date.now();
        lastSize = size;
      }
      if (staleOf(lastGrowth, Date.now())) {
        printStale(`${name}: the terminal log did not grow for 2 minutes`, error);
        failures.push("STALE: the terminal log did not grow");
        break;
      }
      const terminal = scanTerminalLog(readLines(terminalLog));
      if (terminal.failures.length > 0) {
        failures.push(...terminal.failures.map((line) => `terminal: ${line}`));
        break;
      }
      if (exited) {
        failures.push("app:desktop exited before the engine was up");
        break;
      }
      listening = parseReadiness(readLines(sidecarLog)).listening;
      const page = listening === undefined ? undefined : await findPage(debugPort);
      if (page !== undefined) {
        cdp ??= await connectCdp(page);
        ready = bootReady(await cdp.evaluate(BOOT_EXPRESSION));
        if (ready) break;
      }
      log(`${name}: ${Math.round((Date.now() - started) / 1000)} s, waiting (${listening === undefined ? "no listening line yet" : "engine up, waiting for the app"})`);
    }
    if (failures.length === 0 && !ready) failures.push(`the app did not reach boot state ready within ${timeoutMs / 1000} s`);

    if (failures.length === 0 && listening !== undefined) {
      const health = await fetch(`${listening.url}/healthz`).catch(() => undefined);
      if (health?.status !== 200) failures.push(`/healthz answered ${health?.status ?? "nothing"}`);
      await sleep(SETTLE_MS); // late console output; the webview is never reloaded
    }
    if (cdp !== undefined) failures.push(...cdp.findings.map((finding) => `console ${finding.source} ${finding.level}: ${finding.text}`));
    failures.push(...scanSidecarLog(readLines(sidecarLog)).map((line) => `sidecar: ${line}`));
    const terminal = scanTerminalLog(readLines(terminalLog));
    failures.push(...terminal.failures.map((line) => `terminal: ${line}`));
    log(`${name}: terminal log has ${terminal.cargoWarnings} cargo warning lines and ${terminal.viteLines} Vite lines (reported, not failed)`);
  } catch (caught) {
    failures.push(caught instanceof Error ? caught.message : String(caught));
  } finally {
    cdp?.close();
    registry.stopAll(killTree);
    await sleep(2_000);
    if (sidecarStillRunning()) failures.push(`the sidecar ${SIDECAR_EXE} of this build is still running after the stop`);
    if (terminalFd !== undefined) closeSync(terminalFd);
    for (const dir of [workDir, ...profiles]) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    mkdirSync(join(ROOT, "work", "golden"), { recursive: true });
    releaseLock(lock);
  }
  const unique = [...new Set(failures)];
  for (const line of unique) error(`FAILED: ${line}`);
  log(unique.length === 0 ? `${name}: PASS` : `${name}: FAIL`);
  if (unique.some((line) => line.startsWith("STALE:"))) return ExitCode.Stale;
  return unique.length === 0 ? ExitCode.Pass : ExitCode.Fail;
}

if (import.meta.main) {
  process.exit(await runDesktopCheck());
}
