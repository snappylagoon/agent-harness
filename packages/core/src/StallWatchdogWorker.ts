import { appendFileSync } from "node:fs";
import { workerData } from "node:worker_threads";

/**
 * The stall watchdog worker. It runs on its own thread, so it still runs when the main thread is blocked.
 * The main thread posts a heartbeat every `heartbeatMs`. Two loop_stall lines can follow one stall:
 *  - while it lasts: when no heartbeat came for longer than the threshold, one line with `recovered:false`
 *    (the main thread posts no heartbeat while a sync call runs, so the label is the last one it knew, usually none);
 *  - when it ends: the first heartbeat after it brings the slow sync calls that just ended; one line with
 *    `recovered:true`, the final lateMs and `syncRunning` = the slowest of them (the likely cause).
 * Both are written synchronously, in the format of the host log lines.
 */
declare const self: {
  onmessage: ((event: { data: unknown }) => void) | null;
};

type Start = { readonly logFile: string; readonly thresholdMs?: number; readonly checkMs?: number; readonly heartbeatMs?: number; readonly pid?: number };
type Recent = { readonly label: string; readonly ms: number };
type Beat = { readonly label?: string; readonly runningMs?: number; readonly recent?: readonly Recent[] };

const start = workerData as Start;
const thresholdMs = start.thresholdMs ?? 2_000;
const checkMs = start.checkMs ?? 250;
const heartbeatMs = start.heartbeatMs ?? 250;
const pid = start.pid ?? process.pid;

let lastBeat = performance.now();
let last: Beat = {};
let reported = false;

function write(fields: Record<string, unknown>): void {
  try {
    appendFileSync(start.logFile, `${JSON.stringify({ t: new Date().toISOString(), level: "warn", kind: "loop_stall", pid, ...fields })}\n`);
  } catch {
  }
}

self.onmessage = (event): void => {
  const now = performance.now();
  const beat = event.data as Beat;
  const lateMs = Math.round(now - lastBeat - heartbeatMs);
  if (reported) {
    const recent = beat.recent ?? [];
    const slowest = recent.reduce<Recent | undefined>((best, row) => (best === undefined || row.ms > best.ms ? row : best), undefined);
    write({
      lateMs,
      thresholdMs,
      recovered: true,
      syncRunning: slowest === undefined ? null : { label: slowest.label, runningMs: slowest.ms },
      syncRecent: recent,
    });
  }
  lastBeat = now;
  last = beat;
  reported = false;
};

setInterval(() => {
  if (reported) return;
  const lateMs = Math.round(performance.now() - lastBeat - heartbeatMs);
  if (lateMs <= thresholdMs) return;
  reported = true;
  write({
    lateMs,
    thresholdMs,
    recovered: false,
    syncRunning: last.label === undefined ? null : { label: last.label, runningMs: last.runningMs ?? 0 },
    syncRecent: last.recent ?? [],
  });
}, checkMs).unref?.();
