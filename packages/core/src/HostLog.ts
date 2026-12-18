// The host log: one rotating JSON-lines file in the data folder (`<data>/logs/host.log`) for diagnosing freezes and slow calls.
//
// Every layer calls `hostLog(level, kind, fields)`. A line is `{"t":"<ISO>","level":"warn","kind":"loop_lag","pid":1,...fields}`.
// Rules: a log call never throws and never blocks the caller (lines are buffered and written in one batch); a log failure is
// ignored; fields hold ids, names and numbers, never prompt text, tool arguments or secrets.
import { appendFileSync, existsSync, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { SystemClock } from "./Clock";

export const HostLogLevel = { Debug: "debug", Info: "info", Warn: "warn", Error: "error" } as const;
export type HostLogLevel = (typeof HostLogLevel)[keyof typeof HostLogLevel];

/** The one table of event kinds. A new kind is a new row here: never write the string at the call site. */
export const HostLogKind = {
  HostStart: "host_start",
  HostStop: "host_stop",
  Crash: "crash",
  LoopLag: "loop_lag",
  SlowRequest: "slow_request",
  SlowTransaction: "slow_transaction",
  LeaseWait: "lease_wait",
  LeaseHeld: "lease_held",
  SqlBusy: "sql_busy",
  ChildSpawn: "child_spawn",
  ChildExit: "child_exit",
  SlowChild: "slow_child",
  GitCall: "git_call",
  GitQueue: "git_queue",
  JobStart: "job_start",
  JobEnd: "job_end",
  Memory: "memory",
  ClientEvent: "client_event",
  WorkspaceLoad: "workspace_load",
  Snapshot: "snapshot",
  Watcher: "watcher",
  WorkspaceProbe: "workspace_probe",
} as const;
export type HostLogKind = (typeof HostLogKind)[keyof typeof HostLogKind];

/** The thresholds the instrumented layers share, in milliseconds, so one change retunes every site. */
export const HostLogThresholdMs = {
  LoopLag: 200,
  SlowRequest: 500,
  SlowTransaction: 200,
  LeaseWait: 500,
  LeaseHeld: 5_000,
  SlowChild: 5_000,
  SlowGit: 1_000,
} as const;

export type HostLogFields = Readonly<Record<string, unknown>>;

export type HostLogOptions = {
  /** The folder that holds `host.log` (usually `<data>/logs`). */
  readonly dir: string;
  /** The file name; default `host.log`. */
  readonly file?: string;
  /** The size at which the file rotates; default 5 MB. */
  readonly maxBytes?: number;
  /** How many files are kept, the live one included; default 5. */
  readonly maxFiles?: number;
  /** Lines below this level are dropped; default `info`. */
  readonly minLevel?: HostLogLevel;
  /** The delay before buffered lines are written; default 100 ms. */
  readonly flushMs?: number;
};

const LEVEL_RANK: Readonly<Record<HostLogLevel, number>> = { debug: 0, info: 1, warn: 2, error: 3 };
const PRE_CONFIG_LIMIT = 500;
const clock = new SystemClock();

type State = {
  options: Required<HostLogOptions>;
  path: string;
  size: number;
  ready: boolean;
  buffer: string[];
  timer: ReturnType<typeof setTimeout> | undefined;
};

let state: State | undefined;
// Lines logged before `configureHostLog` (the very start of the process) wait here, so a boot failure is not lost.
const early: string[] = [];

function line(level: HostLogLevel, kind: string, fields: HostLogFields | undefined): string {
  let body: string;
  try {
    body = JSON.stringify({ t: clock.now().toISOString(), level, kind, pid: process.pid, ...fields }, (_key, value) =>
      typeof value === "bigint" ? Number(value) : value instanceof Error ? { name: value.name, message: value.message, stack: value.stack } : value);
  } catch {
    body = JSON.stringify({ t: clock.now().toISOString(), level, kind, pid: process.pid, unserialisable: true });
  }
  return `${body}\n`;
}

function rotate(s: State): void {
  const { maxFiles } = s.options;
  rmSync(`${s.path}.${maxFiles - 1}`, { force: true });
  for (let index = maxFiles - 2; index >= 1; index -= 1) {
    if (existsSync(`${s.path}.${index}`)) {
      renameSync(`${s.path}.${index}`, `${s.path}.${index + 1}`);
    }
  }
  if (existsSync(s.path)) {
    renameSync(s.path, `${s.path}.1`);
  }
  s.size = 0;
}

function write(s: State, text: string): void {
  try {
    if (!s.ready) {
      mkdirSync(dirname(s.path), { recursive: true });
      s.size = existsSync(s.path) ? statSync(s.path).size : 0;
      s.ready = true;
    }
    if (s.size + text.length > s.options.maxBytes && s.size > 0) {
      rotate(s);
    }
    appendFileSync(s.path, text);
    s.size += text.length;
  } catch {
    // the log is a convenience: the host goes on without it
  }
}

/** Write the buffered lines now. Called by the timer and, synchronously, by the crash and stop paths. */
export function flushHostLog(): void {
  const s = state;
  if (s === undefined) {
    return;
  }
  if (s.timer !== undefined) {
    clearTimeout(s.timer);
    s.timer = undefined;
  }
  if (s.buffer.length === 0) {
    return;
  }
  const text = s.buffer.join("");
  s.buffer = [];
  write(s, text);
}

/** Start the log. Safe to call again (a second call replaces the options and keeps the lines already buffered). */
export function configureHostLog(options: HostLogOptions): void {
  flushHostLog();
  const resolved: Required<HostLogOptions> = {
    dir: options.dir,
    file: options.file ?? "host.log",
    maxBytes: options.maxBytes ?? 5 * 1024 * 1024,
    maxFiles: Math.max(2, options.maxFiles ?? 5),
    minLevel: options.minLevel ?? HostLogLevel.Info,
    flushMs: options.flushMs ?? 100,
  };
  state = { options: resolved, path: join(resolved.dir, resolved.file), size: 0, ready: false, buffer: early.splice(0), timer: undefined };
  flushHostLog();
}

/** The path of the live log file, or undefined before `configureHostLog`. */
export function hostLogPath(): string | undefined {
  return state?.path;
}

/** Log one event. Never throws, never blocks: the line is buffered and written within `flushMs`. */
export function hostLog(level: HostLogLevel, kind: HostLogKind, fields?: HostLogFields): void {
  try {
    const s = state;
    if (s === undefined) {
      if (early.length < PRE_CONFIG_LIMIT && LEVEL_RANK[level] >= LEVEL_RANK.info) {
        early.push(line(level, kind, fields));
      }
      return;
    }
    if (LEVEL_RANK[level] < LEVEL_RANK[s.options.minLevel]) {
      return;
    }
    s.buffer.push(line(level, kind, fields));
    if (level === HostLogLevel.Error) {
      flushHostLog();
    } else if (s.timer === undefined) {
      s.timer = setTimeout(flushHostLog, s.options.flushMs);
      // a pending flush must not keep the process alive
      (s.timer as { unref?: () => void }).unref?.();
    }
  } catch {
    // never let a log call fail its caller
  }
}

/**
 * Time a span. Call the returned function when it ends; it logs only if the span took at least `thresholdMs`
 * (0 logs always) and returns the elapsed milliseconds.
 */
export function hostLogSpan(kind: HostLogKind, fields: HostLogFields, thresholdMs = 0, level: HostLogLevel = HostLogLevel.Warn): (extra?: HostLogFields) => number {
  const started = performance.now();
  return (extra) => {
    const ms = Math.round((performance.now() - started) * 10) / 10;
    if (ms >= thresholdMs) {
      hostLog(level, kind, { ...fields, ...extra, ms });
    }
    return ms;
  };
}

/** Reset for tests. */
export function resetHostLogForTests(): void {
  flushHostLog();
  state = undefined;
  early.length = 0;
}
