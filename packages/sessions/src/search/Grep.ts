/**
 * `grep` mode: a model-supplied regular expression, run in code over text a search has read. A model writes the pattern, so it
 * is bounded three ways: a length cap, a scan budget (rows) and a wall-clock timeout. A match that is running
 * cannot be interrupted in its own thread, so the pattern runs in a worker that is terminated when the time is up
 * (`grepScan`); each text is also cut at `GREP_MAX_TEXT` characters first.
 * What was not scanned is reported (`SearchBound`), never silently left out.
 */

import { GREP_MAX_PATTERN, compileRegex } from "@agent-harness/core";
import { WorkerId, workerUrl } from "@agent-harness/core/Workers";
import { refused } from "./Refused";
import { SCAN_BOUND } from "./Rank";

export { GREP_MAX_PATTERN };
/** The most of one text a pattern is run over. */
export const GREP_MAX_TEXT = 100_000;
/** The longest a scan may run unless the host says, in milliseconds. */
export const DEFAULT_SCAN_TIMEOUT_MS = 2000;

/** Why a search did not look at everything it reaches, and the bound that stopped it. */
export type SearchBound = {
  readonly reason: "scan_bound" | "scan_budget" | "timeout";
  /** Rows for `scan_bound` and `scan_budget`, milliseconds for `timeout`. */
  readonly limit: number;
};

/** The pattern as JavaScript compiles it, case-insensitive. `SessionRefused`: `pattern_too_long`, `bad_pattern`, `invalid_input`. */
export function compileGrep(pattern: string | null | undefined): RegExp {
  try {
    return compileRegex(pattern, "i");
  } catch (error) {
    throw refused(error);
  }
}

export type ScanBudget = {
  /** The most rows looked at. */
  readonly rows: number;
  readonly timeoutMs: number;
  /** Milliseconds, monotonic; tests give their own. */
  readonly now?: () => number;
};

export const DEFAULT_SCAN_BUDGET: ScanBudget = { rows: SCAN_BOUND, timeoutMs: DEFAULT_SCAN_TIMEOUT_MS };

export type Scanned<T> = {
  readonly matches: readonly { readonly item: T; readonly index: number; readonly length: number }[];
  /** Null: the scan ended because every row was looked at, or `limit` matched. */
  readonly stopped: SearchBound | null;
};

/** The most rows sent to the worker in one message. */
const BATCH_ROWS = 200;
/** The most characters sent to the worker in one message. */
const BATCH_CHARS = 2_000_000;

type WorkerAnswer = {
  readonly id?: number;
  readonly found?: readonly ({ index: number; length: number } | null)[];
  readonly error?: string;
};

/**
 * `items` (newest first) tested one by one with `pattern`, until `limit` matched, the row budget is spent or the time is: the
 * match of each (where it starts and how long), and what stopped the scan when it did not reach the end.
 *
 * The pattern runs in a worker, so that the time is a real bound: a pattern that backtracks without end is stopped by
 * terminating the worker when `budget.timeoutMs` has passed, and the scan reports `timeout` with what it had found. It serves
 * a grep's pattern and a glob's alike (a glob compiles to a regular expression too).
 */
export async function grepScan<T>(
  items: readonly T[],
  textOf: (item: T) => string,
  pattern: RegExp,
  budget: ScanBudget,
  limit: number,
): Promise<Scanned<T>> {
  const now = budget.now ?? ((): number => performance.now());
  const started = now();
  const realStart = performance.now();
  const matches: { item: T; index: number; length: number }[] = [];
  if (items.length === 0 || limit <= 0) {
    return { matches, stopped: null };
  }
  const url = workerUrl(WorkerId.Grep, import.meta.url); // a missing file is a WorkerMissingError naming it (docs/BUNDLE_CONTRACT.md), not a hang
  const worker = new Worker(url);
  (worker as Worker & { unref(): void }).unref(); // Bun's Worker has `unref`; the DOM lib's (the app's tests compile this file with it) does not
  const waiting: ((answer: WorkerAnswer) => void)[] = [];
  worker.onmessage = (event: MessageEvent): void => waiting.shift()?.(event.data as WorkerAnswer);
  let failure: string | null = null; // the worker could not start or crashed: remembered, because the error can come before anything waits
  worker.onerror = (event: ErrorEvent): void => {
    failure = `${event.message} (worker ${url})`;
    for (const wake of waiting.splice(0)) {
      wake({ error: failure });
    }
  };
  worker.postMessage({ source: pattern.source, flags: pattern.flags });
  let position = 0;
  let nextId = 0;
  try {
    while (position < items.length) {
      if (matches.length >= limit) {
        return { matches, stopped: null };
      }
      if (position >= budget.rows) {
        return { matches, stopped: { reason: "scan_budget", limit: budget.rows } };
      }
      const texts: string[] = [];
      let chars = 0;
      while (position + texts.length < Math.min(items.length, budget.rows) && texts.length < BATCH_ROWS && chars < BATCH_CHARS) {
        const text = textOf(items[position + texts.length] as T).slice(0, GREP_MAX_TEXT);
        texts.push(text);
        chars += text.length;
      }
      const left = budget.timeoutMs - (performance.now() - realStart);
      if (left <= 0) {
        return { matches, stopped: { reason: "timeout", limit: budget.timeoutMs } };
      }
      const answer = await new Promise<WorkerAnswer | null>((resolve) => {
        const timer = setTimeout(() => resolve(null), left);
        waiting.push((value) => {
          clearTimeout(timer);
          resolve(value);
        });
        if (failure !== null) {
          waiting.shift()?.({ error: failure });
        }
        worker.postMessage({ id: nextId++, texts });
      });
      if (answer === null) {
        return { matches, stopped: { reason: "timeout", limit: budget.timeoutMs } };
      }
      if (answer.error !== undefined || answer.found === undefined) {
        throw new Error(`the search worker failed: ${answer.error ?? "no answer"}`);
      }
      for (const [offset, found] of answer.found.entries()) {
        if (matches.length >= limit) {
          return { matches, stopped: null };
        }
        if (now() - started > budget.timeoutMs) {
          return { matches, stopped: { reason: "timeout", limit: budget.timeoutMs } };
        }
        if (found !== null) {
          matches.push({ item: items[position + offset] as T, index: found.index, length: found.length });
        }
      }
      position += texts.length;
    }
    return { matches, stopped: null };
  } finally {
    worker.terminate();
  }
}
