import { appendFileSync, existsSync, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { SystemClock } from "./Clock";

export const HostLogLevel = { Debug: "debug", Info: "info", Warn: "warn", Error: "error" } as const;
export type HostLogLevel = (typeof HostLogLevel)[keyof typeof HostLogLevel];

export const HostLogKind = {
  HostStart: "host_start",
  HostStop: "host_stop",
  Crash: "crash",
  LoopLag: "loop_lag",
  LoopStall: "loop_stall",
  SlowRequest: "slow_request",
  SlowTransaction: "slow_transaction",
  LeaseWait: "lease_wait",
  LeaseHeld: "lease_held",
  NestedLease: "nested_lease",
  LeaseAcrossExternal: "lease_across_external",
  SqlBusy: "sql_busy",
  JournalRetry: "journal_retry",
  Upkeep: "upkeep",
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
  Notice: "notice",
} as const;
export type HostLogKind = (typeof HostLogKind)[keyof typeof HostLogKind];

export const HostLogThresholdMs = {
  LoopLag: 200,
  LoopStall: 2_000,
  SlowRequest: 500,
  SlowTransaction: 200,
  LeaseWait: 500,
  LeaseHeld: 5_000,
  SlowChild: 5_000,
  SlowGit: 1_000,
} as const;

export type HostLogFields = Readonly<Record<string, unknown>>;

export type HostLogOptions = {
  readonly dir: string;
  readonly file?: string;
  readonly maxBytes?: number;
  readonly maxFiles?: number;
  readonly minLevel?: HostLogLevel;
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
  }
}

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

export function hostLogPath(): string | undefined {
  return state?.path;
}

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
      (s.timer as { unref?: () => void }).unref?.();
    }
  } catch {
  }
}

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

export function resetHostLogForTests(): void {
  flushHostLog();
  state = undefined;
  early.length = 0;
}
