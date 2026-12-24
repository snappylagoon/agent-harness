import { HostLogTail, formatDigest, stats } from "./HostLogTail";
import type { HostLogDigest, Stats } from "./HostLogTail";

export const DEFAULT_LOG_POLL_MS = 1000;
export const DEFAULT_RSS_EVERY_MS = 5000;
/** The error code recorded for a call that failed without a wire code. */
export const UNKNOWN_ERROR = "unknown";

export type OpRecord = { readonly op: string; readonly ms: number; readonly code?: string };

export type RssSample = { readonly atMs: number; readonly mb: number };

/** Parses `tasklist /FO CSV /NH` output for one pid: the last column is memory such as "123,456 K". Returns MB. */
export function parseTasklistMb(output: string): number | undefined {
  const line = output.split(/\r?\n/).find((row) => row.trim().startsWith('"'));
  if (line === undefined) return undefined;
  const columns = line.split('","').map((part) => part.replace(/^"|"$/g, ""));
  const memory = columns[columns.length - 1];
  const kb = Number.parseInt((memory ?? "").replace(/[^0-9]/g, ""), 10);
  return Number.isFinite(kb) ? kb / 1024 : undefined;
}

/** Parses `ps -o rss= -p <pid>` output (kilobytes). Returns MB. */
export function parsePsMb(output: string): number | undefined {
  const kb = Number.parseInt(output.trim(), 10);
  return Number.isFinite(kb) ? kb / 1024 : undefined;
}

/** One-shot RSS of a pid in MB; undefined when the pid is gone or the tool fails. Never throws. */
export async function sampleRssMb(pid: number): Promise<number | undefined> {
  try {
    const win = process.platform === "win32";
    const argv = win ? ["tasklist", "/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"] : ["ps", "-o", "rss=", "-p", String(pid)];
    const proc = Bun.spawn(argv, { stdout: "pipe", stderr: "ignore", stdin: "ignore" });
    const text = await new Response(proc.stdout as ReadableStream<Uint8Array>).text();
    await proc.exited;
    return win ? parseTasklistMb(text) : parsePsMb(text);
  } catch {
    return undefined;
  }
}

export type OpSummary = Stats & { readonly errors: number };

export function summarizeOps(records: readonly OpRecord[]): Record<string, OpSummary> {
  const byOp = new Map<string, OpRecord[]>();
  for (const record of records) {
    const list = byOp.get(record.op) ?? [];
    list.push(record);
    byOp.set(record.op, list);
  }
  const out: Record<string, OpSummary> = {};
  for (const [op, list] of [...byOp].sort(([a], [b]) => a.localeCompare(b))) {
    out[op] = { ...stats(list.map((r) => r.ms)), errors: list.filter((r) => r.code !== undefined).length };
  }
  return out;
}

export function countCodes(records: readonly OpRecord[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const record of records) {
    if (record.code !== undefined) out[record.code] = (out[record.code] ?? 0) + 1;
  }
  return out;
}

export type RssSummary = { readonly samples: number; readonly lastMb: number; readonly maxMb: number };

export function summarizeRss(samples: readonly RssSample[]): RssSummary {
  if (samples.length === 0) return { samples: 0, lastMb: Number.NaN, maxMb: Number.NaN };
  return { samples: samples.length, lastMb: samples[samples.length - 1]!.mb, maxMb: samples.reduce((a, s) => (s.mb > a ? s.mb : a), 0) };
}

export type MetricsSummary = {
  readonly ops: Record<string, OpSummary>;
  readonly errorsByCode: Record<string, number>;
  readonly hostRss: RssSummary;
  readonly hostLog: HostLogDigest | undefined;
};

export type MetricsOptions = {
  readonly hostLogPath?: string;
  readonly pid?: number;
  readonly logPollMs?: number;
  readonly rssEveryMs?: number;
  readonly now?: () => number;
  /** Replaces the process sampler (tests). */
  readonly sampleRss?: (pid: number) => Promise<number | undefined>;
};

const fmt = (n: number): string => (Number.isNaN(n) ? "-" : Number.isInteger(n) ? String(n) : n.toFixed(1));

export class MetricsCollector {
  private readonly records: OpRecord[] = [];
  private readonly rss: RssSample[] = [];
  private readonly tail: HostLogTail | undefined;
  private readonly now: () => number;
  private rssTimer: ReturnType<typeof setInterval> | undefined;

  constructor(private readonly options: MetricsOptions = {}) {
    this.now = options.now ?? Date.now;
    this.tail = options.hostLogPath === undefined ? undefined : new HostLogTail(options.hostLogPath, { sinceMs: this.now() });
  }

  /** Records one driver-side call: its latency and, for a failure, its error code. */
  record(op: string, ms: number, code?: string): void {
    this.records.push(code === undefined ? { op, ms } : { op, ms, code });
  }

  /** Times an async call, records it (also when it throws) and rethrows. */
  async time<T>(op: string, run: () => Promise<T>, codeOf: (error: unknown) => string = errorCodeOf): Promise<T> {
    const start = performance.now();
    try {
      const value = await run();
      this.record(op, performance.now() - start);
      return value;
    } catch (error) {
      this.record(op, performance.now() - start, codeOf(error));
      throw error;
    }
  }

  async sampleNow(): Promise<void> {
    const pid = this.options.pid;
    if (pid === undefined) return;
    const mb = await (this.options.sampleRss ?? sampleRssMb)(pid);
    if (mb !== undefined) this.rss.push({ atMs: this.now(), mb });
  }

  start(): void {
    this.tail?.start(this.options.logPollMs ?? DEFAULT_LOG_POLL_MS);
    if (this.options.pid !== undefined && this.rssTimer === undefined) {
      void this.sampleNow();
      this.rssTimer = setInterval(() => void this.sampleNow(), this.options.rssEveryMs ?? DEFAULT_RSS_EVERY_MS);
      (this.rssTimer as { unref?: () => void }).unref?.();
    }
  }

  /** Stops the timers and reads the log one last time. Idempotent. */
  stop(): void {
    this.tail?.stop();
    this.tail?.poll();
    if (this.rssTimer !== undefined) clearInterval(this.rssTimer);
    this.rssTimer = undefined;
  }

  get hostLog(): HostLogTail | undefined {
    return this.tail;
  }

  summary(): MetricsSummary {
    this.tail?.poll();
    return { ops: summarizeOps(this.records), errorsByCode: countCodes(this.records), hostRss: summarizeRss(this.rss), hostLog: this.tail?.digest() };
  }

  format(): string[] {
    const s = this.summary();
    const rows = Object.entries(s.ops).map(
      ([op, v]) => `${op.padEnd(24)} n=${String(v.count).padStart(5)}  p50=${fmt(v.p50)}  p90=${fmt(v.p90)}  p99=${fmt(v.p99)}  max=${fmt(v.max)}  errors=${v.errors}`,
    );
    rows.push(`errors by code: ${JSON.stringify(s.errorsByCode)}`);
    rows.push(`host rss mb: samples=${s.hostRss.samples} last=${fmt(s.hostRss.lastMb)} max=${fmt(s.hostRss.maxMb)}`);
    if (s.hostLog !== undefined) rows.push(...formatDigest(s.hostLog));
    return rows;
  }
}

/** The wire code of a failure: an AgentError carries `code`; anything else is `unknown`. */
export function errorCodeOf(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && code !== "" ? code : UNKNOWN_ERROR;
}
