import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { AiErrorCode, SPEECH_IDLE_UNLOAD_MS } from "@agent-harness/core";

import { ENGINE_TARGETS, targetKey } from "./Catalogue";
import { SpeechError } from "./Engine";
import type { EngineAvailability, EngineExit, SpeechEngine, SpeechEngineDriver } from "./Engine";
import { EngineOp, LineSplitter, encodeLine, pcmToB64 } from "./EngineProtocol";
import type { EngineReply, EngineRequest } from "./EngineProtocol";

export { SPEECH_IDLE_UNLOAD_MS };

export type ChildEngineOptions = {
  /** The command that starts the worker (default: this Bun re-entering `EngineWorker.ts`). */
  readonly command?: readonly string[];
  /** The entry module of the engine, when it is not the installed `transcribe-cpp` package. */
  readonly modulePath?: string | null;
  /** Added to the child's environment. */
  readonly env?: Readonly<Record<string, string>>;
  readonly loadTimeoutMs?: number;
  readonly requestTimeoutMs?: number;
  /** Crashes in a row (without a request that worked) after which the engine gives up. Default 2. */
  readonly maxRestarts?: number;
};

const WORKER = fileURLToPath(new URL("./EngineWorker.ts", import.meta.url));

type Pending = { readonly resolve: (reply: EngineReply) => void; readonly reject: (error: Error) => void; readonly timer: ReturnType<typeof setTimeout> };

/**
 * The real engine: transcribe-cpp in a supervised Bun child. A request that takes longer than its timeout kills the child
 * (`speech_engine_failed`); a crash fails what was pending and the next request starts a new child and loads the model again, up to
 * `maxRestarts` crashes in a row. A native fault or a hang never reaches the host process.
 */
export class ChildEngine implements SpeechEngine {
  private proc: Bun.Subprocess<"pipe", "pipe", "ignore"> | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private readonly listeners: ((exit: EngineExit) => void)[] = [];
  private modelPath: string | null = null;
  private crashes = 0;
  private stopping = false;

  constructor(private readonly options: ChildEngineOptions = {}) {}

  onExit(listener: (exit: EngineExit) => void): void {
    this.listeners.push(listener);
  }

  async load(modelPath: string): Promise<void> {
    this.modelPath = modelPath;
    this.crashes = 0;
    await this.request({ op: EngineOp.Load, modelPath, modulePath: this.options.modulePath ?? null }, this.options.loadTimeoutMs ?? 60_000);
  }

  async transcribe(pcm: Float32Array, language: string | null): Promise<string> {
    const reply = await this.request({ op: EngineOp.Transcribe, pcmB64: pcmToB64(pcm), language }, this.options.requestTimeoutMs ?? 30_000);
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

  private spawn(): Bun.Subprocess<"pipe", "pipe", "ignore"> {
    const command = this.options.command ?? [process.execPath, WORKER];
    const proc = Bun.spawn([...command], { stdin: "pipe", stdout: "pipe", stderr: "ignore", env: { ...process.env, ...this.options.env } });
    this.proc = proc;
    void this.read(proc);
    void proc.exited.then((code) => this.ended(proc, code));
    return proc;
  }

  private async read(proc: Bun.Subprocess<"pipe", "pipe", "ignore">): Promise<void> {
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
    const exit: EngineExit = { code, reason: `the engine process ended (exit code ${String(code)})` };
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
      await this.send({ op: EngineOp.Load, modelPath: this.modelPath, modulePath: this.options.modulePath ?? null }, this.options.loadTimeoutMs ?? 60_000);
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
        reject(new SpeechError(AiErrorCode.SpeechEngineFailed, `the engine did not answer within ${timeoutMs} ms`));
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

/** An installed engine: the per-target package must resolve, then the entry of `transcribe-cpp` is returned. Throws when either is missing. */
function installedEngine(packageName: string): string {
  Bun.resolveSync(`${packageName}/package.json`, process.cwd());
  return Bun.resolveSync("transcribe-cpp", process.cwd());
}

export type ChildEngineDriverOptions = ChildEngineOptions & {
  readonly platform?: string;
  readonly arch?: string;
  /** The data folder: an engine unpacked from the catalogue lives in `<dataDir>/speech/engine/<target>/`. */
  readonly dataDir: string;
  /** Resolves an installed package's entry (default: `Bun.resolveSync`); throws when it is not installed. */
  readonly resolvePackage?: (name: string) => string;
};

/**
 * The real driver. Available when the platform and architecture have an engine target (not Windows arm64) and the engine is found: unpacked in
 * the data folder, or installed as `@transcribe-cpp/<target>` (a development checkout).
 */
export class ChildEngineDriver implements SpeechEngineDriver {
  readonly name = "transcribe-cpp";
  private readonly platform: string;
  private readonly arch: string;

  constructor(private readonly options: ChildEngineDriverOptions) {
    this.platform = options.platform ?? process.platform;
    this.arch = options.arch ?? process.arch;
  }

  availability(): EngineAvailability {
    const target = ENGINE_TARGETS[targetKey(this.platform, this.arch)];
    if (target === undefined) {
      return { available: false, reason: `no speech engine is published for ${this.platform} ${this.arch}` };
    }
    if (this.engineModule(target.package) === null) {
      return { available: false, reason: `the speech engine ${target.package} is not installed on this device` };
    }
    return { available: true };
  }

  create(): SpeechEngine {
    const target = ENGINE_TARGETS[targetKey(this.platform, this.arch)];
    return new ChildEngine({ ...this.options, modulePath: target === undefined ? null : this.engineModule(target.package) });
  }

  /** The entry of the engine library: the unpacked folder first, else an installed package; null when neither is there. */
  private engineModule(packageName: string): string | null {
    const unpacked = join(this.options.dataDir, "speech", "engine", targetKey(this.platform, this.arch), "transcribe-cpp", "dist", "index.js");
    if (existsSync(unpacked)) {
      return unpacked;
    }
    try {
      return (this.options.resolvePackage ?? installedEngine)(packageName);
    } catch {
      return null;
    }
  }
}
