// The host's vital signs, written to the host log (docs/LOGGING.md): the event-loop lag monitor, the 30 s memory sample and the crash handlers.
import { HostLogKind, HostLogLevel, HostLogThresholdMs, flushHostLog, hostLog } from "@agent-harness/core/HostLog";
import type { RequestTracker } from "./Requests";

export const VITALS_TICK_MS = 100;
export const MEMORY_SAMPLE_MS = 30_000;

export type VitalsOptions = {
  readonly requests: RequestTracker;
  /** The jobs running now, when it is cheap to know. */
  readonly runningJobs?: () => number | undefined;
  readonly tickMs?: number;
  readonly memoryMs?: number;
};

/** Start the monitors. Both timers are unref'd. Returns the stop function. */
export function startVitals(options: VitalsOptions): () => void {
  const tick = options.tickMs ?? VITALS_TICK_MS;
  let expected = performance.now() + tick;
  const lag = setInterval(() => {
    const now = performance.now();
    const drift = now - expected;
    expected = now + tick;
    if (drift > HostLogThresholdMs.LoopLag) {
      hostLog(HostLogLevel.Warn, HostLogKind.LoopLag, { driftMs: Math.round(drift), inFlight: options.requests.count, ops: options.requests.oldest() });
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

/** Log an unhandled rejection or an uncaught exception with its stack and flush the log; exit non-zero after an exception. Returns the remove function. */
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
