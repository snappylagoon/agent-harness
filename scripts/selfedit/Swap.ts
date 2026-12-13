/**
 * The swap supervisor (docs/SELF_EDIT.md, "Swap and rollback (handover protocol)"; plan S2.10, S2.11). It runs OUTSIDE the engine it replaces and
 * is plain logic over injected ports (process, clock, file system, git, http, notifications, publish), so a test drives it with fakes and no
 * test ever touches the real app, sidecar or data folder. Every step is written to a small journal BEFORE it starts, so `recoverSwap` can
 * finish what a crashed supervisor left.
 */
import {
  ACTIVE_SIDECAR_FILE,
  parseActiveSidecar,
  planBinarySwitch,
  planRollback,
  serializeActiveSidecar,
  versionedSidecarPath,
} from "../../apps/agent-harness-app/src/sidecar/Binaries";
import type { ActiveSidecar, BinaryStep } from "../../apps/agent-harness-app/src/sidecar/Binaries";

export type Endpoint = { url: string; token: string };

/** A running process the supervisor started (or was handed). `listening` is the url of the `listening` line, null when it never came. */
export type ProcHandle = {
  pid: number;
  stdinClose: () => void;
  exited: Promise<number>;
  kill: () => void;
  listening: (timeoutMs: number) => Promise<string | null>;
};

export type ProcessPort = {
  spawn: (program: string, args: string[], env: Record<string, string>) => ProcHandle;
  /** Runs to the end and returns the exit code and standard output (the `--check` preflight). */
  run: (program: string, args: string[], env: Record<string, string>) => Promise<{ exitCode: number; stdout: string }>;
};
export type ClockPort = { now: () => number; sleep: (ms: number) => Promise<void> };
export type FsPort = {
  copy: (from: string, to: string) => void;
  exists: (path: string) => boolean;
  readText: (path: string) => string | null;
  writeText: (path: string, text: string) => void;
  remove: (path: string) => void;
};
export type GitPort = { tag: (name: string, sha: string) => void; listTags: (prefix: string) => string[]; currentSha: () => string };
export type DrainParams = { timeout_seconds: number; cancel_after_timeout: boolean; restart: boolean; pending_swap: string };
export type DrainResult = { timed_out?: boolean; errors?: string[]; turns_cancelled?: number; turns_waiting?: number; [key: string]: unknown };
export type HttpPort = {
  /** `status` is `ok`, `shutting_down` or `unreachable`. */
  healthz: (endpoint: Endpoint) => Promise<{ status: string; build_id?: string }>;
  rpc: (endpoint: Endpoint, method: string, params: Record<string, unknown>) => Promise<Record<string, unknown>>;
  drain: (endpoint: Endpoint, params: DrainParams) => Promise<DrainResult>;
  shutdown: (endpoint: Endpoint) => Promise<void>;
};
export type NotifyPort = { notify: (note: { level: "info" | "error"; title: string; message: string; outcome: string }) => Promise<void> };
/** Writes the pointer the app reads and emits the `sidecar-restart` payload `{ program }`. */
export type PublishPort = { publishEndpoint: (endpoint: Endpoint, program: string) => Promise<void> };
export type SwapPorts = {
  process: ProcessPort;
  clock: ClockPort;
  fs: FsPort;
  git: GitPort;
  http: HttpPort;
  notify: NotifyPort;
  publish: PublishPort;
  /** A new launch token. */
  newToken: () => string;
};

/** The journal phase written before a step starts. */
export const SwapPhase = {
  Tag: "tag",
  Backup: "backup",
  Preflight: "preflight",
  Drain: "drain",
  StopOld: "stop_old",
  PlaceBinary: "place_binary",
  StartNew: "start_new",
  Health: "health",
  Publish: "publish",
  Rollback: "rollback",
  Done: "done",
  RolledBack: "rolled_back",
  Failed: "failed",
} as const;
export type SwapPhase = (typeof SwapPhase)[keyof typeof SwapPhase];

export const SwapOutcome = { Promoted: "promoted", RolledBack: "rolled_back", Failed: "failed" } as const;
export type SwapOutcome = (typeof SwapOutcome)[keyof typeof SwapOutcome];

export const PRE_PROMOTE_PREFIX = "pre-promote-";

export type SwapOptions = {
  /** The freshly built binary to promote (read only; it is copied to the versioned path). */
  newBinary: string;
  newSha: string;
  /** What /healthz must report; default `newSha`. */
  expectedBuildId?: string;
  /** The Rust target triple (decides `.exe`). */
  triple?: string;
  dataDir: string;
  journalPath: string;
  dbPath: string;
  backupDir: string;
  /** The program the old engine runs when no pointer file says otherwise (the shipped sidecar). */
  oldProgram: string;
  oldEndpoint: Endpoint;
  /** The old engine, when the supervisor owns the process (stdin close and kill are then available). */
  oldProcess?: ProcHandle | null;
  /** Arguments of every engine start (`--data` etc). */
  engineArgs?: string[];
  drain?: { timeoutSeconds: number; cancelAfterTimeout: boolean };
  timing?: Partial<SwapTiming>;
};
export type SwapTiming = { stdinGraceMs: number; shutdownGraceMs: number; listenMs: number; healthMs: number; pollMs: number; checkMs: number };
export const DEFAULT_TIMING: SwapTiming = { stdinGraceMs: 5_000, shutdownGraceMs: 10_000, listenMs: 120_000, healthMs: 60_000, pollMs: 500, checkMs: 120_000 };

export type SwapResult = {
  outcome: SwapOutcome;
  reason: string;
  oldSha: string;
  newSha: string;
  tag: string;
  restoreDb: boolean;
  drain: DrainResult | null;
  /** Things that did not stop the swap but are worth reading (drain timed out, drain errors). */
  notes: string[];
  endpoint: Endpoint | null;
};

type State = {
  oldSha: string;
  oldBuildId: string;
  tag: string;
  restoreDb: boolean;
  oldWorkerId: string | null;
  pointerBefore: ActiveSidecar | null;
  newProgram: string;
  newEndpoint: Endpoint | null;
  dbBackedUp: boolean;
  notes: string[];
  drain: DrainResult | null;
};
export type SwapJournal = { phase: SwapPhase; opts: Omit<SwapOptions, "oldProcess">; state: State };

class SwapFailure extends Error {
  constructor(
    readonly reason: string,
    message: string = reason,
  ) {
    super(message);
  }
}

function timingOf(opts: SwapOptions): SwapTiming {
  return { ...DEFAULT_TIMING, ...opts.timing };
}
function pointerFile(opts: SwapOptions): string {
  return `${opts.dataDir.replace(/[\\/]+$/, "").replaceAll("\\", "/")}/${ACTIVE_SIDECAR_FILE}`;
}
function dbFiles(dbPath: string): string[] {
  return [dbPath, `${dbPath}-wal`, `${dbPath}-shm`];
}
function baseName(path: string): string {
  return path.split(/[\\/]/).pop() as string;
}
function engineEnv(token: string, extra: Record<string, string> = {}): Record<string, string> {
  return { AGENT_HARNESS_LAUNCH_TOKEN: token, ...extra };
}

class Run {
  constructor(
    readonly opts: SwapOptions,
    readonly ports: SwapPorts,
    readonly state: State,
  ) {}

  journal(phase: SwapPhase): void {
    const { oldProcess: _omit, ...opts } = this.opts;
    const entry: SwapJournal = { phase, opts, state: this.state };
    this.ports.fs.writeText(this.opts.journalPath, `${JSON.stringify(entry)}\n`);
  }

  /** Waits for the process to exit, or the time to pass on the injected clock. True when it exited. */
  async waitExit(handle: ProcHandle, ms: number): Promise<boolean> {
    return Promise.race([handle.exited.then(() => true), this.ports.clock.sleep(ms).then(() => false)]);
  }

  /** Polls /healthz until it is unreachable. */
  async waitDown(endpoint: Endpoint, ms: number): Promise<boolean> {
    const end = this.ports.clock.now() + ms;
    while (this.ports.clock.now() <= end) {
      if ((await this.ports.http.healthz(endpoint)).status === "unreachable") return true;
      await this.ports.clock.sleep(timingOf(this.opts).pollMs);
    }
    return false;
  }

  /** The stop ladder: close stdin, wait the grace, POST /shutdown, wait, then kill. */
  async stopEngine(endpoint: Endpoint, handle: ProcHandle | null | undefined): Promise<void> {
    const t = timingOf(this.opts);
    if (handle) {
      handle.stdinClose();
      if (await this.waitExit(handle, t.stdinGraceMs)) return;
    }
    try {
      await this.ports.http.shutdown(endpoint);
    } catch {
      // the engine may be gone already: the wait below decides
    }
    if (handle ? await this.waitExit(handle, t.shutdownGraceMs) : await this.waitDown(endpoint, t.shutdownGraceMs)) return;
    if (handle) handle.kill();
  }

  /** Starts a program with a new launch token and waits for its `listening` line. */
  async startEngine(program: string, env: Record<string, string>): Promise<{ handle: ProcHandle; endpoint: Endpoint }> {
    const token = this.ports.newToken();
    const handle = this.ports.process.spawn(program, this.opts.engineArgs ?? [], engineEnv(token, env));
    const url = await handle.listening(timingOf(this.opts).listenMs);
    if (url === null) {
      handle.kill();
      throw new SwapFailure("start_failed", `${program} did not print its listening line`);
    }
    return { handle, endpoint: { url, token } };
  }

  /** /healthz ok with the expected build id, then one authenticated RPC. */
  async checkHealth(endpoint: Endpoint, buildId: string, handle: ProcHandle): Promise<void> {
    const t = timingOf(this.opts);
    const end = this.ports.clock.now() + t.healthMs;
    let exited = false;
    void handle.exited.then(() => {
      exited = true;
    });
    for (;;) {
      const h = await this.ports.http.healthz(endpoint);
      if (h.status === "ok") {
        if (h.build_id !== buildId) throw new SwapFailure("build_id_mismatch", `expected ${buildId}, got ${String(h.build_id)}`);
        break;
      }
      if (exited) throw new SwapFailure("process_exited");
      if (this.ports.clock.now() >= end) throw new SwapFailure("health_timeout");
      await this.ports.clock.sleep(t.pollMs);
    }
    try {
      await this.ports.http.rpc(endpoint, "meta.info", {});
    } catch (error) {
      throw new SwapFailure("first_rpc_failed", error instanceof Error ? error.message : String(error));
    }
  }

  applySteps(steps: BinaryStep[]): void {
    for (const step of steps) {
      if (step.op === "keep_prev") this.ports.fs.copy(step.from, step.to);
      else this.ports.fs.writeText(pointerFile(this.opts), serializeActiveSidecar(step.pointer));
    }
  }

  result(outcome: SwapOutcome, reason: string, endpoint: Endpoint | null): SwapResult {
    return {
      outcome,
      reason,
      oldSha: this.state.oldSha,
      newSha: this.opts.newSha,
      tag: this.state.tag,
      restoreDb: this.state.restoreDb,
      drain: this.state.drain,
      notes: this.state.notes,
      endpoint,
    };
  }

  /** Put the old engine back (S2.11). `newHandle` is the new process when we own it. Never throws: a failure is outcome `failed`. */
  async rollback(reason: string, newHandle: ProcHandle | null): Promise<SwapResult> {
    const { opts, ports, state } = this;
    let current: Endpoint | null = null;
    try {
      this.journal(SwapPhase.Rollback);
      if (newHandle) {
        newHandle.stdinClose();
        newHandle.kill();
      } else if (state.newEndpoint) {
        await this.stopEngine(state.newEndpoint, null);
      }
      let program = opts.oldProgram;
      const pointer = parseActiveSidecar(ports.fs.readText(pointerFile(opts)) ?? "");
      if (pointer !== null && pointer.path === state.newProgram) {
        const steps = planRollback({ current: pointer.path, prev: state.pointerBefore ? pointer.prevPath : null });
        if (steps.length === 0) ports.fs.remove(pointerFile(opts));
        else this.applySteps(steps);
        program = pointer.prevPath ?? opts.oldProgram;
      } else if (state.pointerBefore) {
        program = state.pointerBefore.path;
      }
      if (state.restoreDb && state.dbBackedUp) {
        for (const file of dbFiles(opts.dbPath)) {
          const saved = `${opts.backupDir}/${baseName(file)}`;
          if (ports.fs.exists(saved)) ports.fs.copy(saved, file);
          else ports.fs.remove(file);
        }
      }
      const started = await this.startEngine(program, {});
      current = started.endpoint;
      await this.checkHealth(started.endpoint, state.oldBuildId, started.handle);
      await ports.publish.publishEndpoint(started.endpoint, program);
      this.journal(SwapPhase.RolledBack);
      const res = this.result(SwapOutcome.RolledBack, reason, started.endpoint);
      await ports.notify.notify({
        level: "error",
        title: "Update rolled back",
        message: `The update ${opts.newSha} was not kept (${reason}); the previous version runs again${state.restoreDb ? " and its database copy was restored" : ""}.`,
        outcome: SwapOutcome.RolledBack,
      });
      return res;
    } catch (error) {
      this.journal(SwapPhase.Failed);
      const why = `${reason}; rollback failed: ${error instanceof Error ? error.message : String(error)}`;
      await ports.notify
        .notify({ level: "error", title: "Update failed and the rollback failed", message: `No engine is confirmed running. ${why}`, outcome: SwapOutcome.Failed })
        .catch(() => undefined);
      return this.result(SwapOutcome.Failed, why, current);
    }
  }
}

function freshState(oldSha: string): State {
  return {
    oldSha,
    oldBuildId: oldSha,
    tag: "",
    restoreDb: false,
    oldWorkerId: null,
    pointerBefore: null,
    newProgram: "",
    newEndpoint: null,
    dbBackedUp: false,
    notes: [],
    drain: null,
  };
}

function nextTag(existing: string[]): string {
  let max = 0;
  for (const name of existing) {
    const n = Number(name.slice(PRE_PROMOTE_PREFIX.length));
    if (name.startsWith(PRE_PROMOTE_PREFIX) && Number.isInteger(n) && n > max) max = n;
  }
  return `${PRE_PROMOTE_PREFIX}${max + 1}`;
}

/** Parses the preflight line of `--check`: null when there is none. */
export function parsePreflight(stdout: string): { old_build_tolerates: boolean; downgrade_refused: boolean } | null {
  for (const line of stdout.split(/\r?\n/)) {
    try {
      const raw = JSON.parse(line) as { event?: string; old_build_tolerates?: unknown; downgrade_refused?: unknown };
      if (raw.event === "preflight") return { old_build_tolerates: raw.old_build_tolerates !== false, downgrade_refused: raw.downgrade_refused === true };
    } catch {
      // not a JSON line
    }
  }
  return null;
}

/** The swap. Returns the outcome; throws nothing for an expected failure. */
export async function swap(opts: SwapOptions, ports: SwapPorts): Promise<SwapResult> {
  const oldSha = ports.git.currentSha();
  const state = freshState(oldSha);
  const run = new Run(opts, ports, state);
  const buildId = opts.expectedBuildId ?? opts.newSha;
  state.pointerBefore = parseActiveSidecar(ports.fs.readText(pointerFile(opts)) ?? "");
  const oldProgram = state.pointerBefore?.path ?? opts.oldProgram;
  state.newProgram = versionedSidecarPath(opts.dataDir, opts.newSha, opts.triple ?? "");
  let newHandle: ProcHandle | null = null;
  const before = await ports.http.healthz(opts.oldEndpoint);
  if (before.build_id) state.oldBuildId = before.build_id;
  try {
    const info = await ports.http.rpc(opts.oldEndpoint, "meta.info", {});
    if (typeof info.worker_id === "string") state.oldWorkerId = info.worker_id;
  } catch {
    state.notes.push("the old worker id could not be read");
  }

  // 1. tag the old sha
  run.journal(SwapPhase.Tag);
  state.tag = nextTag(ports.git.listTags(PRE_PROMOTE_PREFIX));
  ports.git.tag(state.tag, oldSha);

  // 2. database backup
  run.journal(SwapPhase.Backup);
  for (const file of dbFiles(opts.dbPath)) {
    if (ports.fs.exists(file)) {
      ports.fs.copy(file, `${opts.backupDir}/${baseName(file)}`);
      state.dbBackedUp = true;
    }
  }

  // 3. preflight of the new binary: it flags a database restore, it blocks only when it cannot run
  run.journal(SwapPhase.Preflight);
  try {
    const checked = await ports.process.run(opts.newBinary, ["--check", ...(opts.engineArgs ?? [])], {});
    const line = parsePreflight(checked.stdout);
    if (line === null) throw new SwapFailure("preflight_unavailable", "the check printed no preflight line");
    state.restoreDb = checked.exitCode !== 0 || line.downgrade_refused || !line.old_build_tolerates;
  } catch (error) {
    run.journal(SwapPhase.Failed);
    const reason = error instanceof SwapFailure ? error.reason : "preflight_unavailable";
    await ports.notify.notify({ level: "error", title: "Update not started", message: `The preflight of ${opts.newSha} could not run (${reason}); nothing was changed.`, outcome: SwapOutcome.Failed });
    return run.result(SwapOutcome.Failed, reason, null);
  }

  // 4. drain
  run.journal(SwapPhase.Drain);
  try {
    const drained = await ports.http.drain(opts.oldEndpoint, {
      timeout_seconds: opts.drain?.timeoutSeconds ?? 30,
      cancel_after_timeout: opts.drain?.cancelAfterTimeout ?? true,
      restart: true,
      pending_swap: opts.newSha,
    });
    state.drain = drained;
    if (drained.timed_out) state.notes.push("drain timed out");
    for (const e of drained.errors ?? []) state.notes.push(`drain error: ${e}`);
  } catch (error) {
    state.notes.push(`drain failed: ${error instanceof Error ? error.message : String(error)}`);
  }

  // 5. stop the old engine
  run.journal(SwapPhase.StopOld);
  await run.stopEngine(opts.oldEndpoint, opts.oldProcess);

  try {
    // 6. place the new versioned binary
    run.journal(SwapPhase.PlaceBinary);
    if (!ports.fs.exists(state.newProgram)) ports.fs.copy(opts.newBinary, state.newProgram);
    const existing = [`${oldProgram}.prev`].filter((p) => ports.fs.exists(p));
    run.applySteps(planBinarySwitch({ current: state.pointerBefore?.path ?? null, next: state.newProgram, existing }));

    // 7. start the new binary
    run.journal(SwapPhase.StartNew);
    const started = await run.startEngine(state.newProgram, state.oldWorkerId ? { AGENT_HARNESS_PREVIOUS_WORKER: state.oldWorkerId } : {});
    newHandle = started.handle;
    state.newEndpoint = started.endpoint;

    // 8. health
    run.journal(SwapPhase.Health);
    await run.checkHealth(started.endpoint, buildId, started.handle);

    // 9. publish
    run.journal(SwapPhase.Publish);
    await ports.publish.publishEndpoint(started.endpoint, state.newProgram);
    run.journal(SwapPhase.Done);
    return run.result(SwapOutcome.Promoted, "promoted", started.endpoint);
  } catch (error) {
    const reason = error instanceof SwapFailure ? error.reason : "swap_error";
    if (!(error instanceof SwapFailure)) state.notes.push(error instanceof Error ? error.message : String(error));
    return run.rollback(reason, newHandle);
  }
}

/**
 * Finishes the swap a crashed supervisor left in `journalPath`. Before `stop_old` the old engine still runs: nothing to undo but the journal
 * (a drain that already began leaves it refusing turns, so that one restarts the old engine). From `stop_old` to `publish` the swap is rolled
 * back to the old binary. `done`, `rolled_back` and `failed` need nothing.
 */
export async function recoverSwap(journalPath: string, ports: SwapPorts): Promise<SwapResult | { outcome: "nothing_to_recover"; phase: SwapPhase | null }> {
  const text = ports.fs.readText(journalPath);
  if (text === null) return { outcome: "nothing_to_recover", phase: null };
  const entry = JSON.parse(text) as SwapJournal;
  const run = new Run({ ...entry.opts, oldProcess: null }, ports, entry.state);
  const phase = entry.phase;
  if (phase === SwapPhase.Done || phase === SwapPhase.RolledBack || phase === SwapPhase.Failed) return { outcome: "nothing_to_recover", phase };
  const beforeDrain: SwapPhase[] = [SwapPhase.Tag, SwapPhase.Backup, SwapPhase.Preflight];
  if (beforeDrain.includes(phase)) {
    ports.fs.remove(journalPath);
    return run.result(SwapOutcome.RolledBack, "recovered_before_drain", entry.opts.oldEndpoint);
  }
  if (phase === SwapPhase.Drain) {
    // The old engine may be draining (it refuses turns): restart it.
    await run.stopEngine(entry.opts.oldEndpoint, null);
    return run.rollback("recovered_during_drain", null);
  }
  return run.rollback(`recovered_after_${phase}`, null);
}
