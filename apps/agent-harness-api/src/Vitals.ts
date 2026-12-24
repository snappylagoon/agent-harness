import * as jsc from "bun:jsc";
import { heapStats } from "bun:jsc";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { HostLogKind, HostLogLevel, HostLogThresholdMs, flushHostLog, hostLog, hostLogPath } from "@agent-harness/core/HostLog";
import { readCounters } from "@agent-harness/core/Counters";
import { recentSlowSyncCalls, runningSyncCall } from "@agent-harness/core/SyncCalls";
import type { RequestTracker } from "./Requests";

export const VITALS_TICK_MS = 100;
export const MEMORY_SAMPLE_MS = 30_000;

export const HEAP_SNAPSHOT_ENV = "AGENT_HARNESS_HEAP_SNAPSHOT_MB";

/** Parses the opt-in heap snapshot threshold in MB. Unset, empty or not a positive number means off. */
export function heapSnapshotThresholdMb(raw: string | undefined = process.env[HEAP_SNAPSHOT_ENV]): number | undefined {
  const value = Number(raw);
  return raw !== undefined && raw.trim() !== "" && Number.isFinite(value) && value > 0 ? value : undefined;
}

let snapshotTaken = false;

export function resetHeapSnapshotForTests(): void {
  snapshotTaken = false;
}

function writeHeapSnapshot(path: string): void {
  void Bun.write(path, JSON.stringify((jsc as unknown as { generateHeapSnapshotForDebugging(): unknown }).generateHeapSnapshotForDebugging()));
}

export type VitalsOptions = {
  readonly requests: RequestTracker;
  readonly runningJobs?: () => number | undefined;
  readonly tickMs?: number;
  readonly memoryMs?: number;
  /** Heap MB above which one heap snapshot is written. Default: the AGENT_HARNESS_HEAP_SNAPSHOT_MB variable, else off. */
  readonly heapSnapshotMb?: number;
  /** Writes the snapshot to the given path. Default: the bun:jsc heap snapshot. */
  readonly writeSnapshot?: (path: string) => void;
};

export function startVitals(options: VitalsOptions): () => void {
  const tick = options.tickMs ?? VITALS_TICK_MS;
  let expected = performance.now() + tick;
  const lag = setInterval(() => {
    const now = performance.now();
    const drift = now - expected;
    expected = now + tick;
    if (drift > HostLogThresholdMs.LoopLag) {
      const running = runningSyncCall();
      const recent = recentSlowSyncCalls(drift + tick);
      hostLog(HostLogLevel.Warn, HostLogKind.LoopLag, {
        driftMs: Math.round(drift),
        inFlight: options.requests.count,
        ops: options.requests.oldest(),
        ...(running === undefined ? {} : { syncRunning: running }),
        ...(recent.length === 0 ? {} : { syncRecent: recent.map((row) => ({ label: row.label, ms: row.ms })) }),
      });
    }
  }, tick);
  const sample = (): void => {
    const usage = process.memoryUsage();
    const jobs = options.runningJobs?.();
    const heap = heapStats();
    hostLog(HostLogLevel.Info, HostLogKind.Memory, {
      rssMb: Math.round(usage.rss / 1048576),
      heapUsedMb: Math.round(usage.heapUsed / 1048576),
      heapSize: heap.heapSize,
      objectCount: heap.objectCount,
      extraMemorySize: heap.extraMemorySize,
      inFlight: options.requests.count,
      ...(jobs === undefined ? {} : { runningJobs: jobs }),
      ...readCounters(),
    });
    const limit = options.heapSnapshotMb ?? heapSnapshotThresholdMb();
    if (limit !== undefined && !snapshotTaken && usage.heapUsed / 1048576 > limit) {
      snapshotTaken = true;
      const logPath = hostLogPath();
      const path = join(logPath === undefined ? tmpdir() : dirname(logPath), `heap-${process.pid}-${Date.now()}.json`);
      try {
        (options.writeSnapshot ?? writeHeapSnapshot)(path);
        hostLog(HostLogLevel.Warn, HostLogKind.Notice, { message: "heap snapshot written", path, heapUsedMb: Math.round(usage.heapUsed / 1048576), limitMb: limit });
      } catch (error) {
        hostLog(HostLogLevel.Warn, HostLogKind.Notice, { message: "heap snapshot failed", error: error instanceof Error ? error.message : String(error) });
      }
    }
  };
  const memory = setInterval(sample, options.memoryMs ?? MEMORY_SAMPLE_MS);
  for (const timer of [lag, memory]) {
    (timer as { unref?: () => void }).unref?.();
  }
  return () => {
    clearInterval(lag);
    clearInterval(memory);
  };
}

export type CrashOptions = { readonly exit?: (code: number) => void };

export function installCrashHandlers(options: CrashOptions = {}): () => void {
  const exit = options.exit ?? ((code: number) => process.exit(code));
  const onRejection = (reason: unknown): void => {
    hostLog(HostLogLevel.Error, HostLogKind.Crash, { source: "unhandledRejection", error: reason instanceof Error ? reason : { message: String(reason) } });
    flushHostLog();
  };
  const onException = (error: unknown): void => {
    hostLog(HostLogLevel.Error, HostLogKind.Crash, { source: "uncaughtException", error: error instanceof Error ? error : { message: String(error) } });
    flushHostLog();
    exit(1);
  };
  process.on("unhandledRejection", onRejection);
  process.on("uncaughtException", onException);
  return () => {
    process.off("unhandledRejection", onRejection);
    process.off("uncaughtException", onException);
  };
}
