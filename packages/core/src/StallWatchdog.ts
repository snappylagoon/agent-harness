import { HostLogKind, HostLogLevel, HostLogThresholdMs, hostLog } from "./HostLog";
import { recentSlowSyncCalls, runningSyncCall } from "./SyncCalls";
import { WorkerId, WorkerMissingError, workerUrl } from "./Workers";

export const STALL_WATCHDOG_ENV = "AGENT_HARNESS_STALL_WATCHDOG";

export type StallWatchdogOptions = {
  readonly logFile: string;
  readonly heartbeatMs?: number;
  readonly thresholdMs?: number;
  readonly workerUrl?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
};

const RECENT_WINDOW_MS = 30_000;
const WorkerCtor = globalThis.Worker;
const noop = (): void => {};

/**
 * Starts the stall watchdog: a worker thread that writes a loop_stall line to `logFile` when this thread
 * stops sending heartbeats for longer than `thresholdMs`. Returns the stop function. Never throws.
 */
export function startStallWatchdog(options: StallWatchdogOptions): () => void {
  if ((options.env ?? process.env)[STALL_WATCHDOG_ENV] === "0") return noop;
  const heartbeatMs = options.heartbeatMs ?? 250;
  const thresholdMs = options.thresholdMs ?? HostLogThresholdMs.LoopStall;
  let worker: Worker;
  try {
    worker = new WorkerCtor(options.workerUrl ?? workerUrl(WorkerId.StallWatchdog, import.meta.url), {
      workerData: { logFile: options.logFile, thresholdMs, heartbeatMs, checkMs: Math.min(250, heartbeatMs), pid: process.pid },
    } as WorkerOptions);
  } catch (error) {
    hostLog(HostLogLevel.Warn, HostLogKind.Notice, {
      message: "the stall watchdog did not start",
      reason: error instanceof WorkerMissingError ? error.message : (error as Error).message,
    });
    return noop;
  }
  (worker as Worker & { unref(): void }).unref();
  const timer = setInterval(() => {
    const running = runningSyncCall();
    try {
      worker.postMessage({
        label: running?.label,
        runningMs: running?.runningMs,
        recent: recentSlowSyncCalls(RECENT_WINDOW_MS).map((row) => ({ label: row.label, ms: row.ms })),
      });
    } catch {
    }
  }, heartbeatMs);
  timer.unref();
  return () => {
    clearInterval(timer);
    void worker.terminate();
  };
}
