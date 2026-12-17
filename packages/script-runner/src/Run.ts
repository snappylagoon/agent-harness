import { spawn } from "node:child_process";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join, win32 } from "node:path";

import { Capture } from "./Capture.ts";
import { buildEnv } from "./Env.ts";
import { invalidateRuntime, resolveRuntime, type ResolvedRuntime } from "./Resolve.ts";
import { initialRunState, reduceRun, RunPhase, type RunEvent, type RunState } from "./RunState.ts";
import {
  DEFAULT_OUTPUT_CAP_BYTES,
  DEFAULT_TIMEOUT_MS,
  MAX_TIMEOUT_MS,
  ScriptLanguage,
  ScriptRunnerError,
  ScriptRunnerErrorCode,
  type RunRequest,
  type RunResult,
  type ScriptEnvelope,
} from "./Types.ts";

export type RunDeps = {
  readonly resolve?: (language: ScriptLanguage) => Promise<ResolvedRuntime>;
  readonly invalidate?: (language: ScriptLanguage) => void;
  readonly parentEnv?: Readonly<Record<string, string | undefined>>;
  readonly platform?: NodeJS.Platform;
};

/** How long a killed script is waited for before its pipes are given up on. */
const GRACE_MS = 2_000;
const STDERR_TAIL_BYTES = 4_000;
const BUNFIG_NAME = "empty.bunfig.toml";

export function clampTimeout(timeoutMs: number | undefined): number {
  const value = timeoutMs ?? DEFAULT_TIMEOUT_MS;
  return Math.min(MAX_TIMEOUT_MS, Math.max(1, Number.isFinite(value) ? value : DEFAULT_TIMEOUT_MS));
}

/** `{ ok, text, files }` from stdout, or null when stdout is not exactly that. */
export function parseEnvelope(stdout: string): ScriptEnvelope | null {
  let value: unknown;
  try {
    value = JSON.parse(stdout.trim());
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  const { ok, text, files } = value as Record<string, unknown>;
  const list = files === undefined ? [] : files;
  if (typeof ok !== "boolean" || typeof text !== "string" || !Array.isArray(list) || !list.every((one) => typeof one === "string")) {
    return null;
  }
  return { ok, text, files: list as string[] };
}

/** Kill `pid` and what it started: a process group on Unix (the child leads one), `taskkill /T /F` on Windows. */
function killTree(pid: number, platform: NodeJS.Platform, parentEnv: Readonly<Record<string, string | undefined>>): void {
  try {
    if (platform === "win32") {
      const root = parentEnv.SystemRoot ?? parentEnv.SYSTEMROOT ?? "C:\\Windows";
      // async and not waited for: a sync taskkill froze the host event loop for as long as the tree took to die
      const killer = spawn(win32.join(root, "System32", "taskkill.exe"), ["/PID", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore", timeout: 10_000 });
      killer.on("error", () => undefined);
      killer.unref();
    } else {
      process.kill(-pid, "SIGKILL");
    }
  } catch {
    // gone already
  }
}

/** The flags and the file for each language. The bunfig is an empty file in the data folder, so a `bunfig.toml` in the working folder is never read. */
function argvFor(runtime: ResolvedRuntime, request: RunRequest, bunfig: string): string[] {
  switch (request.language) {
    case ScriptLanguage.typescript:
      return [...runtime.argv, "--no-env-file", "--no-install", `--config=${bunfig}`, "run", request.file];
    case ScriptLanguage.python:
      return [...runtime.argv, "-I", "-X", "utf8", request.file];
    case ScriptLanguage.bash:
      return [...runtime.argv, request.file];
  }
}

/** Run one script with its JSON input. Rejects with `ScriptRunnerError` only when the run cannot start (no runtime, a bad request). */
export async function run(request: RunRequest, deps: RunDeps = {}): Promise<RunResult> {
  if (typeof request.input !== "object" || request.input === null || Array.isArray(request.input)) {
    throw new ScriptRunnerError(ScriptRunnerErrorCode.bad_request, "the input must be a JSON object");
  }
  const platform = deps.platform ?? process.platform;
  const parentEnv = deps.parentEnv ?? process.env;
  const timeoutMs = clampTimeout(request.timeoutMs);
  const runtime = await (deps.resolve ?? ((language) => resolveRuntime(language)))(request.language);
  mkdirSync(request.dataDir, { recursive: true });
  const bunfig = join(request.dataDir, BUNFIG_NAME);
  if (request.language === ScriptLanguage.typescript) {
    writeFileSync(bunfig, "");
  }
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const stdout = new Capture(request.maxOutputBytes ?? DEFAULT_OUTPUT_CAP_BYTES, join(request.dataDir, `spill-${stamp}.out`));
  const stderrLog = join(request.dataDir, "stderr.log");
  let stderrTail = "";
  const started = Date.now();

  let state: RunState = initialRunState;
  const dispatch = (event: RunEvent): void => {
    state = reduceRun(state, event);
  };

  const done = new Promise<void>((resolve) => {
    if (request.signal?.aborted === true) {
      dispatch({ kind: "abort" });
      resolve();
      return;
    }
    const env = buildEnv({ parent: parentEnv, platform, pathDirs: runtime.pathDirs, ...(request.env === undefined ? {} : { declared: request.env }), extra: runtime.extraEnv });
    const [program, ...args] = argvFor(runtime, request, bunfig);
    let grace: ReturnType<typeof setTimeout> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let finished = false;
    const end = (): void => {
      if (!finished) {
        finished = true;
        clearTimeout(timer);
        clearTimeout(grace);
        request.signal?.removeEventListener("abort", onAbort);
        resolve();
      }
    };
    const stop = (event: RunEvent): void => {
      const before = state;
      dispatch(event);
      if (state === before) {
        return;
      }
      if (child?.pid !== undefined) {
        killTree(child.pid, platform, parentEnv);
      }
      // a grandchild that kept a pipe open must not hold the run
      grace = setTimeout(() => {
        child?.stdout?.destroy();
        child?.stderr?.destroy();
        end();
      }, GRACE_MS);
    };
    const onAbort = (): void => stop({ kind: "abort" });
    let child: ReturnType<typeof spawn> | undefined;
    try {
      child = spawn(program as string, args, {
        cwd: request.cwd,
        env,
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
        detached: platform !== "win32",
      });
    } catch (error) {
      dispatch({ kind: "spawn_error", message: error instanceof Error ? error.message : String(error) });
      resolve();
      return;
    }
    child.on("spawn", () => dispatch({ kind: "spawned", pid: child?.pid }));
    timer = setTimeout(() => stop({ kind: "timeout" }), timeoutMs);
    request.signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout?.on("data", (chunk: Buffer) => stdout.push(chunk));
    child.stderr?.on("data", (chunk: Buffer) => {
      stderrTail = (stderrTail + chunk.toString("utf8")).slice(-STDERR_TAIL_BYTES);
      try {
        appendFileSync(stderrLog, chunk);
      } catch {
        // no log is not a failed run
      }
    });
    child.stdin?.on("error", () => {
      // the script closed stdin before reading it all
    });
    child.stdin?.end(JSON.stringify(request.input));
    child.on("error", (error) => {
      dispatch({ kind: "spawn_error", message: error.message });
      end();
    });
    child.on("close", (code) => {
      dispatch({ kind: "exited", code });
      end();
    });
  });
  await done;

  const durationMs = Date.now() - started;
  const out = stdout.finish();
  const common = { durationMs, stderrTail: stderrTail.trim() };
  const final = state;
  switch (final.phase) {
    case RunPhase.finished: {
      const envelope = out.cut === 0 ? parseEnvelope(out.text) : null;
      return { status: "finished", envelope, unstructured: envelope === null, text: envelope === null ? out.text : envelope.text, cutBytes: out.cut, ...(out.spillPath === undefined ? {} : { spillPath: out.spillPath }), ...common };
    }
    case RunPhase.failed:
      (deps.invalidate ?? ((language) => invalidateRuntime(language)))(request.language);
      return { status: "failed", exitCode: final.exitCode, message: final.message, ...common };
    case RunPhase.timed_out:
      return { status: "timed_out", timeoutMs, ...common };
    case RunPhase.aborted:
      return { status: "aborted", ...common };
    default:
      // the reducer reaches a terminal state before `done` resolves
      return { status: "failed", exitCode: null, message: `the run ended in state ${final.phase}`, ...common };
  }
}
