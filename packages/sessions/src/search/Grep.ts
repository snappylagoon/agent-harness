
import { GREP_MAX_PATTERN, compileRegex } from "@agent-harness/core";
import { WorkerId, workerUrl } from "@agent-harness/core/Workers";
import { refused } from "./Refused";
import { SCAN_BOUND } from "./Rank";

export { GREP_MAX_PATTERN };
export const GREP_MAX_TEXT = 100_000;
export const DEFAULT_SCAN_TIMEOUT_MS = 2000;

export type SearchBound = {
  readonly reason: "scan_bound" | "scan_budget" | "timeout";
  readonly limit: number;
};

export function compileGrep(pattern: string | null | undefined): RegExp {
  try {
    return compileRegex(pattern, "i");
  } catch (error) {
    throw refused(error);
  }
}

export type ScanBudget = {
  readonly rows: number;
  readonly timeoutMs: number;
  readonly now?: () => number;
};

export const DEFAULT_SCAN_BUDGET: ScanBudget = { rows: SCAN_BOUND, timeoutMs: DEFAULT_SCAN_TIMEOUT_MS };

export type Scanned<T> = {
  readonly matches: readonly { readonly item: T; readonly index: number; readonly length: number }[];
  readonly stopped: SearchBound | null;
};

const BATCH_ROWS = 200;
const BATCH_CHARS = 2_000_000;

type WorkerAnswer = {
  readonly id?: number;
  readonly found?: readonly ({ index: number; length: number } | null)[];
  readonly error?: string;
};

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
  const url = workerUrl(WorkerId.Grep, import.meta.url);
  const worker = new Worker(url);
  (worker as Worker & { unref(): void }).unref();
  const waiting: ((answer: WorkerAnswer) => void)[] = [];
  worker.onmessage = (event: MessageEvent): void => waiting.shift()?.(event.data as WorkerAnswer);
  let failure: string | null = null;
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
