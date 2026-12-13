/**
 * Starts the API program as a parent process does (the desktop shell): its own temp data dir, a launch token in the
 * environment, `--port 0`, standard input held open, one JSON `listening` line on standard output (plan section 4).
 * It never touches a process it did not start (stops by its own pid, never by image name) nor the real app data folder.
 */
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { consumerRows } from "@agent-harness/api/ConsumerPlugins";

import { ProcessRegistry, printStale } from "../Golden";

export const LISTEN_TIMEOUT_MS = 30_000;
export const STOP_GRACE_MS = 15_000;
export const SIDECAR_EXE_ENV = "GOLDEN_SIDECAR_EXE";
export const LAUNCH_TOKEN_ENV = "AGENT_HARNESS_LAUNCH_TOKEN";
const TOKEN_ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
const TOKEN_BODY_LENGTH = 43;
const TOKEN_PREFIX = "agha_launch_";

export type Listening = { readonly event: "listening"; readonly port: number; readonly url: string };

/** The `listening` line of the program, or undefined for any other line. */
export function parseListening(line: string): Listening | undefined {
  try {
    const value = JSON.parse(line) as Partial<Listening> | null;
    if (value?.event === "listening" && typeof value.port === "number" && typeof value.url === "string") {
      return { event: "listening", port: value.port, url: value.url };
    }
  } catch {
    // not JSON: another line
  }
  return undefined;
}

/** The process name of a golden test (`agent-harness-golden-<id>`), also the temp dir prefix. */
export function processName(id: string): string {
  return ProcessRegistry.nameOf(id);
}

/** A fresh, well-formed launch token: `agha_launch_` and 43 characters. */
export function launchToken(): string {
  let body = "";
  for (const byte of randomBytes(TOKEN_BODY_LENGTH)) body += TOKEN_ALPHABET[byte % TOKEN_ALPHABET.length];
  return `${TOKEN_PREFIX}${body}`;
}

/** What `stop` needs of a child: a fake in the unit tests. */
export type ChildLike = {
  readonly pid: number;
  readonly exited: Promise<number>;
  closeStdin(): void;
};

export type StopperOptions = {
  readonly child: ChildLike;
  readonly graceMs?: number;
  /** Kills the child's tree by its own pid. */
  readonly killTree: (pid: number) => void;
  /** Removes what the sidecar left (the temp dir). */
  readonly cleanup: () => void;
  readonly error?: (line: string) => void;
};

/** An idempotent stop: close stdin, wait up to `graceMs`, only then kill the pid, then clean up. */
export function makeStopper(options: StopperOptions): () => Promise<{ exitCode: number }> {
  let pending: Promise<{ exitCode: number }> | undefined;
  const run = async (): Promise<{ exitCode: number }> => {
    const { child, killTree, cleanup } = options;
    try {
      child.closeStdin();
    } catch {
      // already closed
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<"timeout">((resolve) => {
      timer = setTimeout(() => resolve("timeout"), options.graceMs ?? STOP_GRACE_MS);
    });
    const first = await Promise.race([child.exited, timeout]);
    clearTimeout(timer);
    let exitCode: number;
    if (first === "timeout") {
      printStale(`the sidecar (pid ${child.pid}) did not exit after its stdin closed`, options.error ?? console.error);
      try {
        killTree(child.pid);
      } catch {
        // already gone
      }
      exitCode = await child.exited;
    } else {
      exitCode = first;
    }
    cleanup();
    return { exitCode };
  };
  return () => (pending ??= run());
}

function killOwnTree(pid: number): void {
  if (process.platform === "win32") {
    // by pid only: never by image name
    Bun.spawnSync(["taskkill", "/PID", String(pid), "/T", "/F"], { stdout: "ignore", stderr: "ignore" });
  } else {
    process.kill(pid, "SIGKILL");
  }
}

function removeDir(dir: string): void {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  } catch {
    // held by the OS for a moment: a temp folder
  }
}

export type SpawnSidecarOptions = {
  /** The golden test id (`G50`): names the process and the temp dir. */
  readonly id: string;
  /** The program as an argv prefix; default: the compiled exe in GOLDEN_SIDECAR_EXE, else bun on the source entry. */
  readonly command?: readonly string[];
  readonly extraArgs?: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
  readonly agentModel?: string;
  readonly plugins?: string;
  /**
   * Serve Bedrock: the consumer rows with the shipped model catalogue and the Bedrock provider in place of the scripted `fake` one (the
   * AWS profile and region come from the environment). Written as a plugins file in the data dir; ignored when `plugins` is given.
   */
  readonly bedrock?: boolean;
  /** Keep session traces in `<data dir>/traces` (`--trace`): without it every trace route answers `trace_not_configured` and the verifier cannot read. On with `bedrock`. */
  readonly trace?: boolean;
  readonly token?: string;
  readonly listenTimeoutMs?: number;
};

export type SpawnedSidecar = {
  readonly url: string;
  readonly port: number;
  readonly token: string;
  readonly dataDir: string;
  readonly logFile: string;
  readonly pid: number;
  /** `agent-harness-golden-<id>`. */
  readonly name: string;
  stderrLines(): string[];
  stdoutLines(): string[];
  /** A request with the bearer token; the body is parsed as JSON (null when it is not). */
  fetchJson(path: string, init?: RequestInit): Promise<{ status: number; body: unknown }>;
  stop(): Promise<{ exitCode: number }>;
};

const ROOT = join(import.meta.dir, "..", "..");

/** The default command: the compiled exe when GOLDEN_SIDECAR_EXE is set, else the source entry (consumer plugin set, no build). */
export function defaultCommand(env: Readonly<Record<string, string | undefined>> = process.env): string[] {
  const exe = env[SIDECAR_EXE_ENV];
  if (exe !== undefined && exe !== "") return [exe];
  return ["bun", join(dirname(Bun.resolveSync("@agent-harness/api", ROOT)), "Sidecar.ts")];
}

async function collect(stream: ReadableStream<Uint8Array>, lines: string[], onLine?: (line: string) => void): Promise<void> {
  const decoder = new TextDecoder();
  let rest = "";
  const push = (line: string): void => {
    if (line.trim() === "") return;
    lines.push(line);
    onLine?.(line);
  };
  for await (const chunk of stream) {
    rest += decoder.decode(chunk, { stream: true });
    const parts = rest.split(/\r?\n/);
    rest = parts.pop() ?? "";
    parts.forEach(push);
  }
  push(rest);
}

/** The consumer rows with the shipped catalogue and the Bedrock provider instead of the scripted one. */
export function bedrockRows(dataDir: string): readonly Record<string, unknown>[] {
  return consumerRows(dataDir).flatMap((row) => {
    if (row["id"] === "models") {
      return [{ id: "models", module: "@agent-harness/plugin-models/Catalogue" }, { id: "bedrock", module: "@agent-harness/plugin-providers/Bedrock" }];
    }
    return row["id"] === "fake" ? [] : [row];
  });
}

export async function spawnSidecar(options: SpawnSidecarOptions): Promise<SpawnedSidecar> {
  const name = processName(options.id);
  const dataDir = mkdtempSync(join(tmpdir(), `${name}-`));
  const logFile = join(dataDir, "sidecar.log");
  const token = options.token ?? launchToken();
  let plugins = options.plugins;
  if (plugins === undefined && options.bedrock === true) {
    plugins = join(dataDir, "plugins.json");
    writeFileSync(plugins, JSON.stringify({ plugins: bedrockRows(dataDir) }));
  }
  const argv = [
    ...(options.command ?? defaultCommand()),
    "--data",
    dataDir,
    "--port",
    "0",
    "--log-file",
    logFile,
    "--exit-on-stdin-close",
    "--agent-model",
    options.agentModel ?? "fake:scripted",
    ...(plugins === undefined ? [] : ["--plugins", plugins]),
    ...((options.trace ?? options.bedrock) === true ? ["--trace", join(dataDir, "traces")] : []),
    ...(options.extraArgs ?? []),
  ];
  const proc = Bun.spawn(argv, {
    cwd: ROOT,
    env: { ...process.env, ...options.env, [LAUNCH_TOKEN_ENV]: token },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  new ProcessRegistry().add(proc.pid, options.id);

  const stdout: string[] = [];
  const stderr: string[] = [];
  let listening: Listening | undefined;
  let wake: (() => void) | undefined;
  void collect(proc.stdout as ReadableStream<Uint8Array>, stdout, (line) => {
    listening ??= parseListening(line);
    if (listening !== undefined) wake?.();
  }).catch(() => undefined);
  void collect(proc.stderr as ReadableStream<Uint8Array>, stderr).catch(() => undefined);

  const stop = makeStopper({
    child: { pid: proc.pid, exited: proc.exited, closeStdin: () => (proc.stdin as { end(): void }).end() },
    killTree: killOwnTree,
    cleanup: () => removeDir(dataDir),
  });

  const fail = async (message: string): Promise<never> => {
    await stop();
    throw new Error(`${message}\nstderr:\n${stderr.join("\n")}`);
  };

  let timer: ReturnType<typeof setTimeout> | undefined;
  const outcome = await new Promise<"listening" | "exited" | "timeout">((resolve) => {
    wake = () => resolve("listening");
    void proc.exited.then(() => resolve(listening === undefined ? "exited" : "listening"));
    timer = setTimeout(() => resolve("timeout"), options.listenTimeoutMs ?? LISTEN_TIMEOUT_MS);
    if (listening !== undefined) resolve("listening");
  });
  clearTimeout(timer);
  if (outcome === "timeout") {
    printStale(`${name} printed no listening line`, console.error);
    return fail(`STALE: ${name} printed no listening line`);
  }
  if (outcome === "exited" || listening === undefined) {
    return fail(`${name} exited before it listened`);
  }
  const ready: Listening = listening;
  return {
    url: ready.url,
    port: ready.port,
    token,
    dataDir,
    logFile,
    pid: proc.pid,
    name,
    stderrLines: () => [...stderr],
    stdoutLines: () => [...stdout],
    async fetchJson(path, init = {}) {
      const headers = { Authorization: `Bearer ${token}`, ...(init.headers as Record<string, string> | undefined) };
      const response = await fetch(`${ready.url}${path}`, { ...init, headers });
      return { status: response.status, body: await response.json().catch(() => null) };
    },
    stop,
  };
}
