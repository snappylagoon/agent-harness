import { existsSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { AiErrorCode, SPEECH_IDLE_UNLOAD_MS } from "@agent-harness/core";

import { ENGINE_TARGETS, WINDOWS_ENGINE_LIBRARY, packagedNativeDirectory, targetKey } from "./Catalogue";
import { SpeechError } from "./Engine";
import type { EngineAvailability, EngineExit, SpeechEngine, SpeechEngineDriver } from "./Engine";
import { EngineBackend, EngineOp, LineSplitter, encodeLine, pcmToB64 } from "./EngineProtocol";
import type { EngineReply, EngineRequest } from "./EngineProtocol";

export { SPEECH_IDLE_UNLOAD_MS };

export type ChildEngineOptions = {
  /** The command that starts the worker (default: this Bun re-entering `EngineWorker.ts`). */
  readonly command?: readonly string[];
  /** The child's working directory: the engine folder, from which `transcribe-cpp` and `koffi` resolve. */
  readonly cwd?: string;
  /** The entry module of the engine, when it is not the `transcribe-cpp` package the child resolves from its folder. */
  readonly modulePath?: string | null;
  /** Added to the child's environment (which is minimal: no secret of the host reaches it). */
  readonly env?: Readonly<Record<string, string>>;
  readonly loadTimeoutMs?: number;
  readonly requestTimeoutMs?: number;
  /** Crashes in a row (without a request that worked) after which the engine gives up. Default 2. */
  readonly maxRestarts?: number;
};

/** What the child gets of the host's environment: enough to find system libraries and a temp folder, nothing else. */
const CHILD_ENV_KEYS = ["PATH", "SystemRoot", "TEMP", "TMP"] as const;
const childEnv = (extra: Readonly<Record<string, string>> | undefined): Record<string, string> => {
  const env: Record<string, string> = {};
  for (const key of CHILD_ENV_KEYS) {
    const value = process.env[key];
    if (value !== undefined) {
      env[key] = value;
    }
  }
  return { ...env, ...extra };
};

/** The load includes a warm-up run (the first GPU run builds its pipelines: 8 to 28 s measured), so it gets two minutes. */
const LOAD_TIMEOUT_MS = 120_000;
/** How much of the child's stderr is kept for a failure message. */
const STDERR_TAIL_CHARS = 600;

const WORKER = fileURLToPath(new URL("./EngineWorker.ts", import.meta.url));

type Pending = { readonly resolve: (reply: EngineReply) => void; readonly reject: (error: Error) => void; readonly timer: ReturnType<typeof setTimeout> };

/**
 * The real engine: transcribe-cpp in a supervised Bun child. A request that takes longer than its timeout kills the child
 * (`speech_engine_failed`); a crash fails what was pending and the next request starts a new child and loads the model again, up to
 * `maxRestarts` crashes in a row. A native fault or a hang never reaches the host process.
 */
export class ChildEngine implements SpeechEngine {
  private proc: Bun.Subprocess<"pipe", "pipe", "pipe"> | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private readonly listeners: ((exit: EngineExit) => void)[] = [];
  private modelPath: string | null = null;
  private useGpu = false;
  private crashes = 0;
  private stopping = false;
  private stderrTail = "";

  constructor(private readonly options: ChildEngineOptions = {}) {}

  onExit(listener: (exit: EngineExit) => void): void {
    this.listeners.push(listener);
  }

  async load(modelPath: string, options: { readonly useGpu?: boolean } = {}): Promise<EngineBackend> {
    this.modelPath = modelPath;
    this.useGpu = options.useGpu === true;
    this.crashes = 0;
    const reply = await this.request({ op: EngineOp.Load, modelPath, modulePath: this.options.modulePath ?? null, useGpu: this.useGpu }, this.options.loadTimeoutMs ?? LOAD_TIMEOUT_MS);
    return reply.backend ?? EngineBackend.Cpu;
  }

  async transcribe(pcm: Float32Array, language: string | null, prompt: string | null = null): Promise<string> {
    const reply = await this.request({ op: EngineOp.Transcribe, pcmB64: pcmToB64(pcm), language, prompt }, this.options.requestTimeoutMs ?? 30_000);
    this.crashes = 0;
    return reply.ok ? (reply.text ?? "") : "";
  }

  async unload(): Promise<void> {
    const proc = this.proc;
    this.modelPath = null;
    if (proc === null) {
      return;
    }
    this.stopping = true;
    try {
      await this.send({ op: EngineOp.Unload }, 1_000);
    } catch {
      // the child is killed next anyway
    }
    proc.kill();
    await proc.exited;
    this.proc = null;
    this.stopping = false;
  }

  private spawn(): Bun.Subprocess<"pipe", "pipe", "pipe"> {
    const command = this.options.command ?? [process.execPath, WORKER];
    const proc = Bun.spawn([...command], { stdin: "pipe", stdout: "pipe", stderr: "pipe", cwd: this.options.cwd, windowsHide: true, env: childEnv(this.options.env) });
    this.proc = proc;
    void this.read(proc);
    void this.collectStderr(proc);
    void proc.exited.then((code) => this.ended(proc, code));
    return proc;
  }

  /** The last bytes the child wrote to stderr: what a failure of the engine says (a native library prints its reason there). */
  private async collectStderr(proc: Bun.Subprocess<"pipe", "pipe", "pipe">): Promise<void> {
    try {
      for await (const chunk of proc.stderr) {
        this.stderrTail = (this.stderrTail + new TextDecoder().decode(chunk)).slice(-STDERR_TAIL_CHARS);
      }
    } catch {
      // the pipe closed with the child
    }
  }

  private async read(proc: Bun.Subprocess<"pipe", "pipe", "pipe">): Promise<void> {
    const lines = new LineSplitter();
    for await (const chunk of proc.stdout) {
      for (const line of lines.push(chunk)) {
        const reply = JSON.parse(line) as EngineReply;
        const waiting = this.pending.get(reply.id);
        if (waiting !== undefined) {
          this.pending.delete(reply.id);
          clearTimeout(waiting.timer);
          waiting.resolve(reply);
        }
      }
    }
  }

  private ended(proc: Bun.Subprocess, code: number | null): void {
    if (this.proc !== proc) {
      return;
    }
    this.proc = null;
    if (this.stopping) {
      return;
    }
    this.crashes += 1;
    const said = this.stderrTail.trim();
    const exit: EngineExit = { code, reason: `the engine process ended (exit code ${String(code)})${said === "" ? "" : `: ${said}`}` };
    for (const [id, waiting] of this.pending) {
      this.pending.delete(id);
      clearTimeout(waiting.timer);
      waiting.reject(new SpeechError(AiErrorCode.SpeechEngineFailed, exit.reason));
    }
    for (const listener of this.listeners) {
      listener(exit);
    }
  }

  /** One request to the child: started (and the model loaded again after a crash) when there is none; failures become `speech_engine_failed`. */
  private async request(body: DistributiveOmit<EngineRequest, "id">, timeoutMs: number): Promise<EngineReply & { readonly ok: true }> {
    if (this.proc === null && body.op !== EngineOp.Load) {
      if (this.modelPath === null) {
        throw new SpeechError(AiErrorCode.SpeechEngineFailed, "no model is loaded");
      }
      if (this.crashes > (this.options.maxRestarts ?? 2)) {
        throw new SpeechError(AiErrorCode.SpeechEngineFailed, "the engine process keeps crashing");
      }
      await this.send({ op: EngineOp.Load, modelPath: this.modelPath, modulePath: this.options.modulePath ?? null, useGpu: this.useGpu }, this.options.loadTimeoutMs ?? LOAD_TIMEOUT_MS);
    }
    return this.send(body, timeoutMs);
  }

  private async send(body: DistributiveOmit<EngineRequest, "id">, timeoutMs: number): Promise<EngineReply & { readonly ok: true }> {
    const proc = this.proc ?? this.spawn();
    const id = this.nextId++;
    const reply = await new Promise<EngineReply>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        // the child is abandoned first, so its exit is not taken for a crash and the next request starts a new one
        if (this.proc === proc) {
          this.proc = null;
        }
        reject(new SpeechError(AiErrorCode.SpeechEngineFailed, `the engine did not answer within ${timeoutMs} ms${this.stderrTail.trim() === "" ? "" : `: ${this.stderrTail.trim()}`}`));
        proc.kill();
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        proc.stdin.write(encodeLine({ ...body, id } as EngineRequest));
        void proc.stdin.flush();
      } catch (error) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(new SpeechError(AiErrorCode.SpeechEngineFailed, error instanceof Error ? error.message : String(error)));
      }
    });
    if (!reply.ok) {
      throw new SpeechError(AiErrorCode.SpeechEngineFailed, reply.error);
    }
    return reply as EngineReply & { readonly ok: true };
  }
}

type DistributiveOmit<T, K extends keyof never> = T extends unknown ? Omit<T, K> : never;

/** The development lookup: the per-target package must resolve, then the entry of `transcribe-cpp` is returned. Throws when either is missing. */
function installedEngine(packageName: string): string {
  Bun.resolveSync(`${packageName}/package.json`, process.cwd());
  return Bun.resolveSync("transcribe-cpp", process.cwd());
}

/** The env var the shell or outer sets to the packaged engine folder (`<resources>/speech-engine/<platform>-<arch>`). */
export const ENGINE_DIR_ENV = "AGENT_HARNESS_ENGINE_DIR";
/** Set in the child of a compiled sidecar so that the sidecar binary runs as plain Bun on the worker file. */
export const BUN_BE_BUN_ENV = "BUN_BE_BUN";
const TRANSCRIBE_LIBRARY_ENV = "TRANSCRIBE_LIBRARY";
const WORKER_FILE = "worker.js";

export type ChildEngineDriverOptions = Omit<ChildEngineOptions, "command" | "cwd" | "modulePath"> & {
  readonly platform?: string;
  readonly arch?: string;
  /** The packaged engine folder; else the `AGENT_HARNESS_ENGINE_DIR` env var; else the Windows managed runtime's sibling folder; else node_modules (development). */
  readonly engineDir?: string;
  /** The environment the folder variable is read from (default `process.env`). */
  readonly environment?: Readonly<Record<string, string | undefined>>;
  /** Does this file exist? (default `existsSync`; a test needs no real engine). */
  readonly exists?: (path: string) => boolean;
  /** Resolves an installed package's entry (default: `Bun.resolveSync` from the working folder); throws when it is not installed. */
  readonly resolvePackage?: (name: string) => string;
  /** The running executable (default `process.execPath`): Bun itself, or the compiled sidecar. */
  readonly execPath?: string;
};

/** Where the engine was found: a packaged folder (the child runs `worker.js` there) or a development install (the child runs `EngineWorker.ts`). */
type Located = { readonly kind: "folder"; readonly dir: string } | { readonly kind: "module"; readonly modulePath: string };
type Search = { readonly found: Located } | { readonly found: null; readonly looked: string[] };

const isBun = (execPath: string): boolean => /^bun(\.exe)?$/i.test(basename(execPath));

/**
 * The real driver. Unavailable when the platform and architecture have no engine target (Windows arm64), or when the engine is found nowhere.
 * Order: the packaged folder (option, env var, the managed runtime's sibling), then `node_modules` (development).
 */
export class ChildEngineDriver implements SpeechEngineDriver {
  readonly name = "transcribe-cpp";
  private readonly platform: string;
  private readonly arch: string;
  private readonly exists: (path: string) => boolean;
  private readonly execPath: string;

  constructor(private readonly options: ChildEngineDriverOptions = {}) {
    this.platform = options.platform ?? process.platform;
    this.arch = options.arch ?? process.arch;
    this.exists = options.exists ?? existsSync;
    this.execPath = options.execPath ?? process.execPath;
  }

  availability(): EngineAvailability {
    const target = ENGINE_TARGETS[targetKey(this.platform, this.arch)];
    if (target === undefined) {
      return { available: false, reason: `no speech engine is published for ${this.platform} ${this.arch}` };
    }
    const search = this.search(target.package);
    return search.found === null ? { available: false, reason: `the speech engine ${target.package} was not found (looked in ${search.looked.join(", ")})` } : { available: true };
  }

  create(): SpeechEngine {
    const target = ENGINE_TARGETS[targetKey(this.platform, this.arch)];
    const search = target === undefined ? null : this.search(target.package);
    const located = search?.found ?? null;
    const base = { loadTimeoutMs: this.options.loadTimeoutMs, requestTimeoutMs: this.options.requestTimeoutMs, maxRestarts: this.options.maxRestarts };
    if (located === null || target === undefined) {
      return new ChildEngine({ ...base, env: this.options.env });
    }
    if (located.kind === "module") {
      return new ChildEngine({ ...base, env: this.options.env, modulePath: located.modulePath });
    }
    // The packaged engine: Bun runs the bundled worker with the engine folder as its working directory. A compiled sidecar is not Bun, so it is asked to act as Bun.
    const asBun: Record<string, string> = isBun(this.execPath) ? {} : { [BUN_BE_BUN_ENV]: "1" };
    const nativeLibrary: Record<string, string> = this.platform === "win32" ? {
      [TRANSCRIBE_LIBRARY_ENV]: resolve(packagedNativeDirectory(located.dir, this.platform, target.package), WINDOWS_ENGINE_LIBRARY),
    } : {};
    return new ChildEngine({ ...base, command: [this.execPath, join(located.dir, WORKER_FILE)], cwd: located.dir, env: { ...asBun, ...this.options.env, ...nativeLibrary } });
  }

  private folders(): string[] {
    const key = targetKey(this.platform, this.arch);
    const given = this.options.engineDir ?? (this.options.environment ?? process.env)[ENGINE_DIR_ENV];
    const managed = isBun(this.execPath) ? [join(dirname(this.execPath), "..", "speech-engine", key)] : [];
    return [...(given === undefined || given === "" ? [] : [given]), ...managed];
  }

  private search(packageName: string): Search {
    const looked: string[] = [];
    for (const dir of this.folders()) {
      looked.push(dir);
      const native = packagedNativeDirectory(dir, this.platform, packageName);
      const complete = ["transcribe-cpp", "koffi"].every((name) => this.exists(join(dir, "node_modules", name, "package.json")))
        && this.exists(join(native, "package.json"))
        && (this.platform !== "win32" || this.exists(join(native, WINDOWS_ENGINE_LIBRARY)));
      if (complete && this.exists(join(dir, WORKER_FILE))) {
        return { found: { kind: "folder", dir } };
      }
    }
    looked.push("node_modules");
    try {
      return { found: { kind: "module", modulePath: (this.options.resolvePackage ?? installedEngine)(packageName) } };
    } catch {
      return { found: null, looked };
    }
  }
}
