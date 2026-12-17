import { CLIENT_LOG_MAX_EVENTS, CLIENT_LOG_MAX_TEXT, ClientEventKind } from "@agent-harness/protocol";
import type { ClientEventKind as ClientEventKindType } from "@agent-harness/protocol";

// The app reports what it saw that was slow or broken to the host log (`client.log`, docs/LOGGING.md): long tasks, window errors, slow or
// failed calls. Events are batched, rate limited (at most `MAX_PER_MINUTE` a minute; the rest are dropped) and hold no content: a kind,
// a short name, a number and a short error message. Nothing here reads a body, a prompt or a token.

export type ClientReportEvent = {
  readonly kind: ClientEventKindType;
  readonly name?: string;
  readonly message?: string;
  readonly ms?: number;
  readonly status?: number;
};
export type ClientReportSender = (events: readonly ClientReportEvent[]) => Promise<unknown> | void;

export const LONG_TASK_MS = 200;
export const SLOW_FETCH_MS = 1000;
export const MAX_PER_MINUTE = 20;
export const BATCH_MS = 2000;
const MINUTE_MS = 60_000;
/** The path of the call that sends the report: never reported itself. */
export const CLIENT_LOG_PATH = "/client-log";

const clip = (text: string | undefined): string | undefined => (text === undefined ? undefined : text.slice(0, CLIENT_LOG_MAX_TEXT));

export type ClientReporter = {
  readonly report: (event: ClientReportEvent) => void;
  /** Where batches go. Events reported before a sender is attached wait for it. */
  readonly attach: (send: ClientReportSender) => void;
  readonly flush: () => void;
  /** The events dropped by the rate limit so far. */
  readonly dropped: () => number;
};

export function createClientReporter(options: { readonly now?: () => number; readonly setTimer?: (run: () => void, ms: number) => unknown } = {}): ClientReporter {
  const now = options.now ?? (() => Date.now());
  const setTimer = options.setTimer ?? ((run, ms) => setTimeout(run, ms));
  let send: ClientReportSender | undefined;
  let queue: ClientReportEvent[] = [];
  let windowStart = now();
  let used = 0;
  let dropped = 0;
  let scheduled = false;

  const flush = (): void => {
    scheduled = false;
    if (send === undefined || queue.length === 0) {
      return;
    }
    const batch = queue.splice(0, CLIENT_LOG_MAX_EVENTS);
    try {
      void Promise.resolve(send(batch)).catch(() => undefined);
    } catch {
      // reporting must never break the app
    }
    if (queue.length > 0) {
      schedule();
    }
  };
  const schedule = (): void => {
    if (!scheduled && send !== undefined) {
      scheduled = true;
      setTimer(flush, BATCH_MS);
    }
  };

  return {
    report(event) {
      const at = now();
      if (at - windowStart >= MINUTE_MS) {
        windowStart = at;
        used = 0;
      }
      if (used >= MAX_PER_MINUTE) {
        dropped += 1;
        return;
      }
      used += 1;
      const name = clip(event.name);
      const message = clip(event.message);
      queue.push({ kind: event.kind, ...(name === undefined ? {} : { name }), ...(message === undefined ? {} : { message }), ...(event.ms === undefined ? {} : { ms: Math.round(event.ms) }), ...(event.status === undefined ? {} : { status: event.status }) });
      schedule();
    },
    attach(next) {
      send = next;
      schedule();
    },
    flush,
    dropped: () => dropped,
  };
}

/** The one reporter of the window. */
export const clientReporter = createClientReporter();

/** Observe long tasks, window errors and unhandled rejections. Returns the remove function. */
export function installClientReporting(target: Window & typeof globalThis, reporter: ClientReporter = clientReporter): () => void {
  const removers: (() => void)[] = [];
  const onError = (event: ErrorEvent): void => {
    reporter.report({ kind: ClientEventKind.Error, name: event.error instanceof Error ? event.error.name : "Error", message: event.message });
  };
  const onRejection = (event: PromiseRejectionEvent): void => {
    const reason: unknown = event.reason;
    reporter.report({ kind: ClientEventKind.UnhandledRejection, name: reason instanceof Error ? reason.name : "Rejection", message: reason instanceof Error ? reason.message : typeof reason === "string" ? reason : "" });
  };
  target.addEventListener("error", onError);
  target.addEventListener("unhandledrejection", onRejection);
  removers.push(() => target.removeEventListener("error", onError), () => target.removeEventListener("unhandledrejection", onRejection));
  try {
    const observer = new target.PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (entry.duration > LONG_TASK_MS) {
          reporter.report({ kind: ClientEventKind.LongTask, ms: entry.duration });
        }
      }
    });
    observer.observe({ entryTypes: ["longtask"] });
    removers.push(() => observer.disconnect());
  } catch {
    // a webview without the longtask entry type: the other reports still work
  }
  return () => removers.forEach((remove) => remove());
}

const routeOf = (input: RequestInfo | URL, init?: RequestInit): string => {
  const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
  const raw = input instanceof Request ? input.url : String(input);
  try {
    return `${method} ${new URL(raw, "http://local").pathname}`;
  } catch {
    return method;
  }
};

/** Wrap a fetch: a call slower than `SLOW_FETCH_MS` to its headers, a status of 500 or more, or a thrown error (not an abort) is reported by method and path. */
export function reportingFetch(inner: typeof fetch, reporter: ClientReporter = clientReporter, now: () => number = () => performance.now()): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const route = routeOf(input, init);
    if (route.endsWith(CLIENT_LOG_PATH)) {
      return await inner(input, init);
    }
    const started = now();
    try {
      const response = await inner(input, init);
      const ms = now() - started;
      if (response.status >= 500) {
        reporter.report({ kind: ClientEventKind.FailedFetch, name: route, status: response.status, ms });
      } else if (ms >= SLOW_FETCH_MS) {
        reporter.report({ kind: ClientEventKind.SlowFetch, name: route, status: response.status, ms });
      }
      return response;
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "AbortError")) {
        reporter.report({ kind: ClientEventKind.FailedFetch, name: route, message: error instanceof Error ? error.message : "", ms: now() - started });
      }
      throw error;
    }
  }) as typeof fetch;
}
