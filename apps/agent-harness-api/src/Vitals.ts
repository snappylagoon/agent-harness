import { HostLogKind, HostLogLevel, HostLogThresholdMs, flushHostLog, hostLog } from "@agent-harness/core/HostLog";
import { recentSlowSyncCalls, runningSyncCall } from "@agent-harness/core/SyncCalls";
import type { RequestTracker } from "./Requests";

export const VITALS_TICK_MS = 100;
export const MEMORY_SAMPLE_MS = 30_000;

export type VitalsOptions = {
  readonly requests: RequestTracker;
  readonly runningJobs?: () => number | undefined;
  readonly tickMs?: number;
  readonly memoryMs?: number;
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
    hostLog(HostLogLevel.Info, HostLogKind.Memory, {
      rssMb: Math.round(usage.rss / 1048576),
      heapUsedMb: Math.round(usage.heapUsed / 1048576),
      inFlight: options.requests.count,
      ...(jobs === undefined ? {} : { runningJobs: jobs }),
    });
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
