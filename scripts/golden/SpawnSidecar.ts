import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { goldenBunCommand } from "./BunCommand";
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

export function parseListening(line: string): Listening | undefined {
  try {
    const value = JSON.parse(line) as Partial<Listening> | null;
    if (value?.event === "listening" && typeof value.port === "number" && typeof value.url === "string") {
      return { event: "listening", port: value.port, url: value.url };
    }
  } catch {
  }
  return undefined;
}

export function processName(id: string): string {
  return ProcessRegistry.nameOf(id);
}

export function launchToken(): string {
  let body = "";
  for (const byte of randomBytes(TOKEN_BODY_LENGTH)) body += TOKEN_ALPHABET[byte % TOKEN_ALPHABET.length];
  return `${TOKEN_PREFIX}${body}`;
}

export type ChildLike = {
  readonly pid: number;
  readonly exited: Promise<number>;
  closeStdin(): void;
};

export type StopperOptions = {
  readonly child: ChildLike;
  readonly graceMs?: number;
  readonly killTree: (pid: number) => void;
  readonly cleanup: () => void;
  readonly error?: (line: string) => void;
};

export function makeStopper(options: StopperOptions): () => Promise<{ exitCode: number }> {
  let pending: Promise<{ exitCode: number }> | undefined;
  const run = async (): Promise<{ exitCode: number }> => {
    const { child, killTree, cleanup } = options;
    try {
      child.closeStdin();
    } catch {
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
    Bun.spawnSync(["taskkill", "/PID", String(pid), "/T", "/F"], { stdout: "ignore", stderr: "ignore" });
  } else {
    process.kill(pid, "SIGKILL");
  }
}

function removeDir(dir: string): void {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  } catch {
  }
}

export type SpawnSidecarOptions = {
  readonly id: string;
  readonly command?: readonly string[];
  readonly extraArgs?: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
  readonly agentModel?: string;
  readonly plugins?: string;
  /** Plugin rows written to a generated plugins file inside the sidecar data folder when `plugins` is absent. */
  readonly pluginsRows?: (dataDir: string) => readonly Record<string, unknown>[];
  readonly bedrock?: boolean;
  readonly trace?: boolean;
  readonly token?: string;
  /** An existing data folder to use instead of a new one under the temp folder; the sidecar removes it on stop. */
  readonly dataDir?: string;
  readonly listenTimeoutMs?: number;
};

export type SpawnedSidecar = {
  readonly url: string;
  readonly port: number;
  readonly token: string;
  readonly dataDir: string;
  readonly logFile: string;
  readonly pid: number;
  readonly name: string;
  stderrLines(): string[];
  stdoutLines(): string[];
  fetchJson(path: string, init?: RequestInit): Promise<{ status: number; body: unknown }>;
  stop(): Promise<{ exitCode: number }>;
};

const ROOT = join(import.meta.dir, "..", "..");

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
  const dataDir = options.dataDir ?? mkdtempSync(join(tmpdir(), `${name}-`));
  const logFile = join(dataDir, "sidecar.log");
  const token = options.token ?? launchToken();
  let plugins = options.plugins;
  if (plugins === undefined && options.bedrock === true) {
    plugins = join(dataDir, "plugins.json");
    writeFileSync(plugins, JSON.stringify({ plugins: bedrockRows(dataDir) }));
  } else if (plugins === undefined && options.pluginsRows !== undefined) {
    plugins = join(dataDir, "plugins.json");
    writeFileSync(plugins, JSON.stringify({ plugins: options.pluginsRows(dataDir) }));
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
  const live = options.bedrock ?? ((options.env?.["LIVE"] ?? process.env["LIVE"]) === "1");
  const proc = Bun.spawn(goldenBunCommand(argv, live), {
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
