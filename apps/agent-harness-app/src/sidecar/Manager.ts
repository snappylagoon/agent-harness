// The lifecycle of the API sidecar, as plain TypeScript over a `Spawner` port. The Tauri adapter (`TauriSpawner.ts`) is the only part
// that touches the shell plugin; a fake spawner drives this in `tests/app/Sidecar.test.ts`. The order, from docs/specs/COMPILE_SPIKE.md:
//   spawn with the token in the environment (never an argument) -> read the `listening` line from stdout -> poll GET /healthz
//   -> hand the URL and the token to the UI. Stop: POST SHUTDOWN_PATH (`/api/v1/harness/shutdown`) with the token, wait for the exit, then kill.
import { SHUTDOWN_PATH } from "@agent-harness/client-sdk";

/** One line of the child's output, or its end. */
export type SpawnedProcess = {
  onLine(listener: (stream: "stdout" | "stderr", line: string) => void): void;
  onExit(listener: (info: { code: number | null; signal: number | null }) => void): void;
  onError(listener: (message: string) => void): void;
  /** A hard stop (on Windows a terminate: no handler runs in the child). */
  kill(): Promise<void>;
};

export type SpawnSpec = {
  readonly env: Readonly<Record<string, string>>;
  /** The versioned binary to run (docs/SELF_EDIT.md, "Versioned binaries"); absent: the sidecar the app ships. */
  readonly program?: string;
};

/** `spawn` resolves with the child; anything it printed or any exit before a listener attached is replayed to the listener. */
export interface Spawner {
  spawn(spec: SpawnSpec): Promise<SpawnedProcess>;
}

/** The phases of the sidecar: a closed set. */
export const SidecarPhase = {
  Idle: "idle",
  Starting: "starting",
  Ready: "ready",
  /** The running engine is being replaced by another build: the old child is going or gone, the new one is not up yet. */
  Restarting: "restarting",
  Stopping: "stopping",
  Stopped: "stopped",
  Failed: "failed",
} as const;
export type SidecarPhase = (typeof SidecarPhase)[keyof typeof SidecarPhase];

/** What can happen to the sidecar. Every change of status is one of these events, checked against `SIDECAR_TRANSITIONS`. */
export const SidecarEvent = {
  /** `start()` was called. */
  BeginStart: "begin_start",
  /** A step of the start-up finished (spawn, listening, health): stays in `starting`. */
  Advance: "advance",
  /** The engine is being replaced: `restart()` was called, or the child exited while a swap was pending. */
  BeginRestart: "begin_restart",
  /** The health check answered. */
  BecomeReady: "become_ready",
  /** `stop()` was called. */
  BeginStop: "begin_stop",
  /** The child is gone after a stop. */
  FinishStop: "finish_stop",
  /** The start-up failed, or the child died after it was ready. */
  Fail: "fail",
} as const;
export type SidecarEvent = (typeof SidecarEvent)[keyof typeof SidecarEvent];

/** Which phase an event leads to, from which phase. An event missing from a phase's row is illegal there and is refused. */
export const SIDECAR_TRANSITIONS: Readonly<Record<SidecarPhase, Readonly<Partial<Record<SidecarEvent, SidecarPhase>>>>> = {
  idle: { begin_start: "starting" },
  starting: { advance: "starting", become_ready: "ready", begin_stop: "stopping", fail: "failed" },
  ready: { begin_restart: "restarting", begin_stop: "stopping", fail: "failed" },
  restarting: { advance: "starting", begin_stop: "stopping", fail: "failed" },
  stopping: { finish_stop: "stopped" },
  stopped: { begin_start: "starting" },
  failed: { begin_start: "starting" },
};

/** The phase after `event` from `phase`, or null when the table does not allow it. */
export function nextSidecarPhase(phase: SidecarPhase, event: SidecarEvent): SidecarPhase | null {
  return SIDECAR_TRANSITIONS[phase][event] ?? null;
}

export type SidecarStatus =
  | { readonly phase: "idle" }
  | { readonly phase: "starting"; readonly step: "spawn" | "listening" | "health" }
  | { readonly phase: "ready"; readonly url: string }
  | { readonly phase: "restarting" }
  | { readonly phase: "stopping" }
  | { readonly phase: "stopped" }
  | { readonly phase: "failed"; readonly reason: string; readonly log: readonly string[] };

export type SidecarEndpoint = { readonly url: string; readonly token: string };

export type FetchLike = (input: string, init?: { method?: string; headers?: Record<string, string>; signal?: AbortSignal }) => Promise<{ readonly ok: boolean; readonly status: number }>;

export type SidecarOptions = {
  readonly spawner: Spawner;
  readonly fetch?: FetchLike;
  /** Extra environment for the child (the plugins file, the data folders). The token is set by the manager. */
  readonly env?: Readonly<Record<string, string>>;
  /** Make a token; a test passes a fixed one. */
  readonly makeToken?: () => string;
  /** The first run of an unsigned 120 MB executable can take 30 s to scan. */
  readonly listenTimeoutMs?: number;
  /** The listening wait of a restart: a new unsigned exe is scanned again by the antivirus, so longer than the first one. */
  readonly restartListenTimeoutMs?: number;
  /** True while a swap is pending (the app's swap channel): a child that exits then is an expected handover (`restarting`), not a crash (`failed`). */
  readonly swapPending?: () => boolean;
  readonly healthTimeoutMs?: number;
  readonly healthIntervalMs?: number;
  /** How long a polite stop may take before the kill. */
  readonly stopGraceMs?: number;
  readonly sleep?: (ms: number) => Promise<void>;
};

export const LAUNCH_TOKEN_ENV = "AGENT_HARNESS_LAUNCH_TOKEN";
/** Makes the sidecar stop when its standard input closes: the safety net when the app dies without a polite stop. */
export const EXIT_ON_STDIN_CLOSE_ENV = "AGENT_HARNESS_EXIT_ON_STDIN_CLOSE";
export { SHUTDOWN_PATH };
export const HEALTH_PATH = "/healthz";

const LISTENING_EVENT = "listening";
const LOG_LINES = 50;
const LOOPBACK_URL = /^http:\/\/127\.0\.0\.1:\d{1,5}$/;

export class SidecarError extends Error {
  constructor(
    message: string,
    readonly log: readonly string[],
  ) {
    super(message);
    this.name = "SidecarError";
  }
}

/** The URL from a `{"event":"listening","port":N,"url":"..."}` line, or null for any other line. Only a loopback URL is accepted: the token is handed to it. */
export function parseListening(line: string): string | null {
  if (!line.startsWith("{")) {
    return null;
  }
  try {
    const value = JSON.parse(line) as { event?: unknown; url?: unknown };
    return value.event === LISTENING_EVENT && typeof value.url === "string" && LOOPBACK_URL.test(value.url) ? value.url : null;
  } catch {
    return null;
  }
}

/** `agha_launch_` and 32 random bytes in hex: the shape the server's launch authenticator expects. */
export function randomLaunchToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return `agha_launch_${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export class SidecarManager {
  private current: SidecarStatus = { phase: "idle" };
  private readonly listeners = new Set<(status: SidecarStatus) => void>();
  private child: SpawnedProcess | null = null;
  private endpoint: SidecarEndpoint | null = null;
  private exited: Promise<void> = Promise.resolve();
  /** The start in flight (settled, never rejecting), so a stop during `starting` can wait for it. */
  private starting: Promise<void> = Promise.resolve();
  private stopping: Promise<void> | null = null;
  private restarting = false;
  private log: string[] = [];
  private readonly options: Required<Omit<SidecarOptions, "fetch" | "env" | "makeToken" | "sleep" | "spawner" | "swapPending">> & SidecarOptions;

  constructor(options: SidecarOptions) {
    this.options = { listenTimeoutMs: 60_000, restartListenTimeoutMs: 120_000, healthTimeoutMs: 20_000, healthIntervalMs: 200, stopGraceMs: 5_000, ...options };
  }

  get status(): SidecarStatus {
    return this.current;
  }

  onStatus(listener: (status: SidecarStatus) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Spawn, wait until it listens and answers `/healthz`, and give back where it is and the token. Starting while not idle, stopped or failed is refused. */
  async start(): Promise<SidecarEndpoint> {
    this.log = [];
    const token = (this.options.makeToken ?? randomLaunchToken)();
    // the phase changes before the first await: a second start in the same tick finds `starting` and is refused
    if (!this.apply(SidecarEvent.BeginStart, { phase: "starting", step: "spawn" })) {
      throw new SidecarError(`the sidecar cannot start while ${this.current.phase}`, [...this.log]);
    }
    return this.track(this.run(token, undefined, this.options.listenTimeoutMs));
  }

  /**
   * Replace the running engine with another build: stop the old child politely (it may already be gone after `host.drain`), spawn `spec.program`
   * (the shipped sidecar when absent) with a new launch token, wait until it listens and answers, and give back the new endpoint. On failure the
   * status is `failed` with the log; the supervisor rolls back by calling `restart` again with the previous program. From `failed`, `stopped` or `idle` it
   * is a plain start of that program. Unverified: not run against a real process here (docs/SELF_EDIT.md).
   */
  async restart(spec: { readonly program?: string } = {}): Promise<SidecarEndpoint> {
    this.log = [];
    const token = (this.options.makeToken ?? randomLaunchToken)();
    const from = this.current.phase;
    const replacing = from === SidecarPhase.Ready || from === SidecarPhase.Restarting;
    if (replacing && this.restarting) {
      throw new SidecarError("the sidecar is already restarting", [...this.log]);
    }
    const began = replacing ? from === SidecarPhase.Restarting || this.apply(SidecarEvent.BeginRestart, { phase: "restarting" }) : this.apply(SidecarEvent.BeginStart, { phase: "starting", step: "spawn" });
    if (!began) {
      throw new SidecarError(`the sidecar cannot restart while ${this.current.phase}`, [...this.log]);
    }
    this.restarting = replacing;
    const work = (async () => {
      if (replacing) {
        await this.retire();
      }
      return this.run(token, spec.program, this.options.restartListenTimeoutMs);
    })().finally(() => {
      this.restarting = false;
    });
    return this.track(work);
  }

  private track(run: Promise<SidecarEndpoint>): Promise<SidecarEndpoint> {
    this.starting = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /** The old child of a restart: the shutdown request, then the grace and the kill; nothing to do when it is already gone. */
  private async retire(): Promise<void> {
    const endpoint = this.endpoint;
    if (endpoint !== null) {
      try {
        await (this.options.fetch ?? (fetch as unknown as FetchLike))(`${endpoint.url}${SHUTDOWN_PATH}`, { method: "POST", headers: { Authorization: `Bearer ${endpoint.token}` } });
      } catch {
        // an unreachable server is ended by the kill below
      }
    }
    await this.halt(this.options.stopGraceMs);
  }

  private async run(token: string, program: string | undefined, listenTimeoutMs: number): Promise<SidecarEndpoint> {
    try {
      const child = await this.options.spawner.spawn({ env: { ...this.options.env, [EXIT_ON_STDIN_CLOSE_ENV]: "1", [LAUNCH_TOKEN_ENV]: token }, ...(program === undefined ? {} : { program }) });
      this.child = child;
      const listening = this.watch(child);
      this.abandonIfStopped();
      this.apply(SidecarEvent.Advance, { phase: "starting", step: "listening" });
      const url = await this.within(listening, listenTimeoutMs, "the sidecar did not report where it listens");
      this.abandonIfStopped();
      this.apply(SidecarEvent.Advance, { phase: "starting", step: "health" });
      await this.waitHealthy(url);
      this.abandonIfStopped();
      this.endpoint = { url, token };
      this.apply(SidecarEvent.BecomeReady, { phase: "ready", url });
      return this.endpoint;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      await this.halt();
      // a stop in flight owns the status (it ends in `stopped`): only a start still `starting` fails
      this.apply(SidecarEvent.Fail, { phase: "failed", reason, log: [...this.log] });
      throw new SidecarError(reason, [...this.log]);
    }
  }

  /** The start is abandoned when a stop arrived while it ran. */
  private abandonIfStopped(): void {
    if (this.current.phase !== SidecarPhase.Starting && this.current.phase !== SidecarPhase.Restarting) {
      throw new Error("the sidecar was stopped while it was starting");
    }
  }

  /** Stop politely (the shutdown request), wait for the exit, then kill. Safe to call twice and when nothing runs; during `starting` it ends the spawn and kills the child. */
  stop(): Promise<void> {
    if (this.stopping !== null) {
      return this.stopping;
    }
    const from = this.current.phase;
    if (from !== SidecarPhase.Starting && from !== SidecarPhase.Restarting && from !== SidecarPhase.Ready) {
      return Promise.resolve();
    }
    this.apply(SidecarEvent.BeginStop, { phase: "stopping" });
    this.stopping = this.finishStop(from).finally(() => {
      this.stopping = null;
    });
    return this.stopping;
  }

  private async finishStop(from: SidecarPhase): Promise<void> {
    if (from === SidecarPhase.Starting || from === SidecarPhase.Restarting) {
      // there is no endpoint to ask yet: end the child at once, wait for the start in flight to notice, and end a child it spawned meanwhile
      await this.halt();
      await this.starting;
      await this.halt();
    } else {
      const endpoint = this.endpoint;
      if (endpoint !== null) {
        try {
          await (this.options.fetch ?? (fetch as unknown as FetchLike))(`${endpoint.url}${SHUTDOWN_PATH}`, { method: "POST", headers: { Authorization: `Bearer ${endpoint.token}` } });
        } catch {
          // an unreachable server is stopped by the kill below
        }
      }
      await this.halt(this.options.stopGraceMs);
    }
    this.apply(SidecarEvent.FinishStop, { phase: "stopped" });
  }

  /** Change the status when the table allows `event` from the current phase; an illegal event changes nothing and answers false. */
  private apply(event: SidecarEvent, status: SidecarStatus): boolean {
    if (nextSidecarPhase(this.current.phase, event) !== status.phase) {
      return false;
    }
    this.current = status;
    for (const listener of this.listeners) {
      listener(status);
    }
    return true;
  }

  /** Wire the child's output and exit; resolves with the URL of its listening line, rejects when it exits first or fails to start. */
  private watch(child: SpawnedProcess): Promise<string> {
    let settleExit: () => void = () => undefined;
    this.exited = new Promise<void>((resolve) => (settleExit = resolve));
    return new Promise<string>((resolve, reject) => {
      child.onLine((stream, line) => {
        const url = stream === "stdout" ? parseListening(line) : null;
        if (url !== null) {
          resolve(url);
        } else {
          this.log = [...this.log, `${stream}: ${line}`].slice(-LOG_LINES);
        }
      });
      child.onError((message) => {
        this.log = [...this.log, `error: ${message}`].slice(-LOG_LINES);
        reject(new Error(`the sidecar failed to start: ${message}`));
      });
      child.onExit(({ code, signal }) => {
        const was = this.current.phase;
        // an old child's late exit must not clear the replacement that is already running
        const mine = this.child === child;
        if (mine) {
          this.child = null;
          this.endpoint = null;
        }
        settleExit();
        reject(new Error(`the sidecar exited (code ${code ?? "none"}, signal ${signal ?? "none"}) before it was ready`));
        if (was === SidecarPhase.Ready && mine && this.options.swapPending?.() === true) {
          this.apply(SidecarEvent.BeginRestart, { phase: "restarting" });
        } else if (was === SidecarPhase.Ready && mine) {
          this.apply(SidecarEvent.Fail, { phase: "failed", reason: `the sidecar exited (code ${code ?? "none"}, signal ${signal ?? "none"})`, log: [...this.log] });
        }
      });
    });
  }

  private async waitHealthy(url: string): Promise<void> {
    const fetcher = this.options.fetch ?? (fetch as unknown as FetchLike);
    const sleep = this.options.sleep ?? defaultSleep;
    const deadline = Date.now() + this.options.healthTimeoutMs;
    for (;;) {
      if (this.child === null) {
        throw new Error("the sidecar exited before it answered the health check");
      }
      try {
        const answer = await fetcher(`${url}${HEALTH_PATH}`);
        if (answer.ok) {
          return;
        }
      } catch {
        // not listening yet
      }
      if (Date.now() >= deadline) {
        throw new Error(`the sidecar did not answer ${HEALTH_PATH} within ${this.options.healthTimeoutMs} ms`);
      }
      await sleep(this.options.healthIntervalMs);
    }
  }

  /** End the child: wait `graceMs` for it to exit by itself, then kill it. */
  private async halt(graceMs = 0): Promise<void> {
    const child = this.child;
    if (child === null) {
      return;
    }
    const sleep = this.options.sleep ?? defaultSleep;
    const gone = await Promise.race([this.exited.then(() => true), graceMs > 0 ? sleep(graceMs).then(() => false) : Promise.resolve(false)]);
    if (!gone && this.child !== null) {
      await child.kill().catch(() => undefined);
      this.child = null;
    }
    this.endpoint = null;
  }

  private within<T>(work: Promise<T>, ms: number, message: string): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error(`${message} within ${ms} ms`)), ms)));
    return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
  }
}
