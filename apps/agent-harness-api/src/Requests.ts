// The requests in flight: one entry per running request with its operation name and start time. The server and the WebSocket
// register here; the vitals monitor reads it to say what was running when the event loop lagged. Never holds a body.
import { HostLogKind, HostLogThresholdMs, hostLog, HostLogLevel } from "@agent-harness/core/HostLog";

export type RequestEntry = { readonly op: string; readonly start: number };
export type RequestSummary = { readonly op: string; readonly ms: number };

export class RequestTracker {
  private readonly entries = new Map<number, RequestEntry>();
  private next = 0;

  /** Register a request; call the returned function when it ends (it returns the elapsed milliseconds and logs `slow_request` above the threshold when `logSlow` is true). */
  begin(op: string, logSlow = false): () => number {
    const id = (this.next += 1);
    const start = performance.now();
    this.entries.set(id, { op, start });
    return () => {
      this.entries.delete(id);
      const ms = Math.round((performance.now() - start) * 10) / 10;
      if (logSlow && ms >= HostLogThresholdMs.SlowRequest) {
        hostLog(HostLogLevel.Warn, HostLogKind.SlowRequest, { op, ms });
      }
      return ms;
    };
  }

  get count(): number {
    return this.entries.size;
  }

  /** The longest-running requests first, at most `limit`. */
  oldest(limit = 10): RequestSummary[] {
    const now = performance.now();
    return [...this.entries.values()]
      .sort((a, b) => a.start - b.start)
      .slice(0, limit)
      .map((entry) => ({ op: entry.op, ms: Math.round(now - entry.start) }));
  }
}
