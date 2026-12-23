import { closeSync, existsSync, openSync, readFileSync, readSync, statSync } from "node:fs";

import { HostLogKind } from "@agent-harness/core/HostLog";

// `loop_stall` is written by the stall watchdog (plan step s4); HostLogKind has no constant for it yet.
// One home for the literal here; replace it with the constant when the kind is added.
const LOOP_STALL_KIND = "loop_stall";

export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))]!;
}

export type Stats = { readonly count: number; readonly p50: number; readonly p90: number; readonly p95: number; readonly p99: number; readonly max: number };

export function stats(values: readonly number[]): Stats {
  return {
    count: values.length,
    p50: percentile(values, 50),
    p90: percentile(values, 90),
    p95: percentile(values, 95),
    p99: percentile(values, 99),
    max: values.length === 0 ? Number.NaN : values.reduce((a, b) => (b > a ? b : a), Number.NEGATIVE_INFINITY),
  };
}

export type HeapSample = { readonly atMs: number; readonly mb: number };

/** Ordinary least squares of heap MB over time, in MB per hour. NaN for fewer than 2 samples or no time span. */
export function heapSlopeMbPerHour(samples: readonly HeapSample[]): number {
  if (samples.length < 2) return Number.NaN;
  const n = samples.length;
  const t0 = samples[0]!.atMs;
  let sumT = 0, sumY = 0;
  for (const s of samples) { sumT += s.atMs - t0; sumY += s.mb; }
  const meanT = sumT / n, meanY = sumY / n;
  let num = 0, den = 0;
  for (const s of samples) {
    const dt = s.atMs - t0 - meanT;
    num += dt * (s.mb - meanY);
    den += dt * dt;
  }
  return den === 0 ? Number.NaN : (num / den) * 3_600_000;
}

export type MemoryDigest = { readonly samples: number; readonly rssMbLast: number; readonly rssMbMax: number; readonly heapUsedMbLast: number; readonly heapUsedMbMax: number; readonly heapSlopeMbPerHour: number };

export type HostLogDigest = {
  readonly lines: number;
  readonly byKind: Readonly<Record<string, number>>;
  readonly loopLag: Stats;
  readonly loopLagInFlightMax: number;
  readonly loopStall: Stats;
  readonly leaseWait: Stats;
  readonly leaseWaitOutcomes: Readonly<Record<string, number>>;
  readonly leaseHeld: Stats;
  readonly gitQueue: Stats;
  readonly gitQueueMaxQueued: number;
  readonly gitQueueTimedOut: number;
  readonly slowTransaction: Stats;
  readonly slowTransactionMaxStatements: number;
  readonly sqlBusy: Stats;
  readonly sqlBusyRetriesSum: number;
  readonly sqlBusyRetriesMax: number;
  readonly sqlBusyOutcomes: Readonly<Record<string, number>>;
  readonly slowRequest: Stats;
  readonly slowRequestStatus: Readonly<Record<string, number>>;
  readonly sqlMs: Stats;
  readonly awaitMs: Stats;
  readonly syncRunningMax: number;
  readonly memory: MemoryDigest;
};

const finite = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) ? value : undefined);
const first = (line: Record<string, unknown>, ...fields: string[]): number | undefined => {
  for (const field of fields) {
    const value = finite(line[field]);
    if (value !== undefined) return value;
  }
  return undefined;
};
const maxOf = (values: readonly number[]): number => (values.length === 0 ? Number.NaN : Math.max(...values));
const bump = (counts: Record<string, number>, key: unknown): void => {
  const name = typeof key === "string" || typeof key === "number" ? String(key) : "?";
  counts[name] = (counts[name] ?? 0) + 1;
};

/** Collects host.log lines one by one; `digest()` can be called at any time. */
export class HostLogDigester {
  private lines = 0;
  private readonly byKind: Record<string, number> = {};
  private readonly lag: number[] = [];
  private readonly inFlight: number[] = [];
  private readonly stall: number[] = [];
  private readonly leaseWait: number[] = [];
  private readonly leaseOutcomes: Record<string, number> = {};
  private readonly leaseHeld: number[] = [];
  private readonly git: number[] = [];
  private readonly gitQueued: number[] = [];
  private gitTimedOut = 0;
  private readonly tx: number[] = [];
  private readonly txStatements: number[] = [];
  private readonly busy: number[] = [];
  private readonly busyRetries: number[] = [];
  private readonly busyOutcomes: Record<string, number> = {};
  private readonly request: number[] = [];
  private readonly requestStatus: Record<string, number> = {};
  private readonly sql: number[] = [];
  private readonly awaited: number[] = [];
  private readonly syncRunning: number[] = [];
  private readonly rss: number[] = [];
  private readonly heap: HeapSample[] = [];

  constructor(private readonly sinceMs = Number.NEGATIVE_INFINITY) {}

  /** Returns false for a line that is empty, not JSON, not an object, or older than `sinceMs`. */
  add(raw: string): boolean {
    if (raw.trim() === "") return false;
    let line: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return false;
      line = parsed as Record<string, unknown>;
    } catch {
      return false;
    }
    const at = typeof line.t === "string" ? Date.parse(line.t) : Number.NaN;
    if (Number.isFinite(this.sinceMs) && !(at >= this.sinceMs)) return false;
    this.lines++;
    const kind = typeof line.kind === "string" ? line.kind : "?";
    this.byKind[kind] = (this.byKind[kind] ?? 0) + 1;
    this.fold(kind, line, at);
    return true;
  }

  private fold(kind: string, line: Record<string, unknown>, at: number): void {
    const push = (to: number[], value: number | undefined): void => { if (value !== undefined) to.push(value); };
    switch (kind) {
      case HostLogKind.LoopLag:
        push(this.lag, finite(line.driftMs));
        push(this.inFlight, finite(line.inFlight));
        break;
      case LOOP_STALL_KIND:
        push(this.stall, first(line, "driftMs", "stallMs", "ms"));
        break;
      case HostLogKind.LeaseWait:
        push(this.leaseWait, finite(line.waitedMs));
        bump(this.leaseOutcomes, line.outcome);
        break;
      case HostLogKind.LeaseHeld:
        push(this.leaseHeld, first(line, "heldMs", "ms"));
        break;
      case HostLogKind.GitQueue:
        push(this.git, finite(line.waitMs));
        push(this.gitQueued, finite(line.queued));
        if (line.timedOut === true) this.gitTimedOut++;
        break;
      case HostLogKind.SlowTransaction:
        push(this.tx, finite(line.ms));
        push(this.txStatements, finite(line.statements));
        push(this.sql, finite(line.sqlMs));
        push(this.awaited, finite(line.awaitMs));
        break;
      case HostLogKind.SqlBusy:
        push(this.busy, finite(line.waitedMs));
        push(this.busyRetries, finite(line.retries));
        bump(this.busyOutcomes, line.outcome);
        break;
      case HostLogKind.SlowRequest:
        push(this.request, finite(line.ms));
        if (line.status !== undefined) bump(this.requestStatus, line.status);
        push(this.sql, finite(line.sqlMs));
        push(this.awaited, finite(line.awaitMs));
        break;
      case HostLogKind.Memory: {
        const rss = finite(line.rssMb);
        const heap = finite(line.heapUsedMb);
        push(this.rss, rss);
        if (heap !== undefined && Number.isFinite(at)) this.heap.push({ atMs: at, mb: heap });
        break;
      }
      default:
        break;
    }
    const running = line.syncRunning;
    push(this.syncRunning, typeof running === "object" && running !== null ? finite((running as Record<string, unknown>).runningMs) : finite(running));
  }

  digest(): HostLogDigest {
    const heapMbs = this.heap.map((s) => s.mb);
    return {
      lines: this.lines,
      byKind: { ...this.byKind },
      loopLag: stats(this.lag),
      loopLagInFlightMax: maxOf(this.inFlight),
      loopStall: stats(this.stall),
      leaseWait: stats(this.leaseWait),
      leaseWaitOutcomes: { ...this.leaseOutcomes },
      leaseHeld: stats(this.leaseHeld),
      gitQueue: stats(this.git),
      gitQueueMaxQueued: maxOf(this.gitQueued),
      gitQueueTimedOut: this.gitTimedOut,
      slowTransaction: stats(this.tx),
      slowTransactionMaxStatements: maxOf(this.txStatements),
      sqlBusy: stats(this.busy),
      sqlBusyRetriesSum: this.busyRetries.reduce((a, b) => a + b, 0),
      sqlBusyRetriesMax: maxOf(this.busyRetries),
      sqlBusyOutcomes: { ...this.busyOutcomes },
      slowRequest: stats(this.request),
      slowRequestStatus: { ...this.requestStatus },
      sqlMs: stats(this.sql),
      awaitMs: stats(this.awaited),
      syncRunningMax: maxOf(this.syncRunning),
      memory: {
        samples: this.heap.length,
        rssMbLast: this.rss.length === 0 ? Number.NaN : this.rss[this.rss.length - 1]!,
        rssMbMax: maxOf(this.rss),
        heapUsedMbLast: heapMbs.length === 0 ? Number.NaN : heapMbs[heapMbs.length - 1]!,
        heapUsedMbMax: maxOf(heapMbs),
        heapSlopeMbPerHour: heapSlopeMbPerHour(this.heap),
      },
    };
  }
}

export function digestHostLog(input: string | readonly string[], opts: { readonly sinceMs?: number } = {}): HostLogDigest {
  const digester = new HostLogDigester(opts.sinceMs);
  for (const raw of typeof input === "string" ? input.split("\n") : input) digester.add(raw);
  return digester.digest();
}

export type HostLogTailOptions = {
  readonly sinceMs?: number;
  /** Keep the raw lines for the report (default true). */
  readonly keepRaw?: boolean;
  /** Most raw lines kept; the oldest are dropped first (default 200000). */
  readonly maxRaw?: number;
};

type Tracked = { ino: bigint; offset: number };

/** Follows `host.log` across rotation (`host.log` renamed to `host.log.1`) and never throws on a missing file. */
export class HostLogTail {
  private readonly digester: HostLogDigester;
  private readonly raw: string[] = [];
  private tracked: Tracked | undefined;
  private rest: Buffer = Buffer.alloc(0);
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(readonly path: string, private readonly options: HostLogTailOptions = {}) {
    this.digester = new HostLogDigester(options.sinceMs);
  }

  /** Reads what was appended since the last poll and returns the new complete lines. */
  poll(): string[] {
    try {
      return this.pollOnce();
    } catch {
      return [];
    }
  }

  private pollOnce(): string[] {
    if (!existsSync(this.path)) return [];
    const stat = statSync(this.path, { bigint: true });
    const out: string[] = [];
    const known = this.tracked;
    if (known !== undefined && stat.ino !== known.ino) {
      this.drainRotated(known, out);
      this.tracked = { ino: stat.ino, offset: 0 };
      this.rest = Buffer.alloc(0);
    } else if (known !== undefined && Number(stat.size) < known.offset) {
      this.tracked = { ino: stat.ino, offset: 0 };
      this.rest = Buffer.alloc(0);
    } else if (known === undefined) {
      this.tracked = { ino: stat.ino, offset: 0 };
    }
    const at = this.tracked!;
    this.readFrom(this.path, at, Number(stat.size), out);
    for (const line of out) this.accept(line);
    return out;
  }

  private drainRotated(old: Tracked, out: string[]): void {
    const rotated = `${this.path}.1`;
    if (!existsSync(rotated)) return;
    const stat = statSync(rotated, { bigint: true });
    if (stat.ino !== old.ino) return;
    this.readFrom(rotated, { ino: old.ino, offset: old.offset }, Number(stat.size), out);
  }

  private readFrom(file: string, at: Tracked, size: number, out: string[]): void {
    if (size <= at.offset) return;
    const fd = openSync(file, "r");
    try {
      const chunk = Buffer.alloc(size - at.offset);
      const got = readSync(fd, chunk, 0, chunk.length, at.offset);
      at.offset += got;
      let data = Buffer.concat([this.rest, chunk.subarray(0, got)]);
      let newline = data.indexOf(0x0a);
      while (newline >= 0) {
        out.push(data.subarray(0, newline).toString("utf8").replace(/\r$/, ""));
        data = data.subarray(newline + 1);
        newline = data.indexOf(0x0a);
      }
      this.rest = Buffer.from(data);
    } finally {
      closeSync(fd);
    }
    if (file === this.path) this.tracked = at;
  }

  private accept(line: string): void {
    this.digester.add(line);
    if (this.options.keepRaw === false) return;
    this.raw.push(line);
    const cap = this.options.maxRaw ?? 200_000;
    if (this.raw.length > cap) this.raw.splice(0, this.raw.length - cap);
  }

  /** The raw lines kept so far (empty when `keepRaw` is false). */
  get lines(): readonly string[] {
    return this.raw;
  }

  digest(): HostLogDigest {
    return this.digester.digest();
  }

  start(intervalMs: number): void {
    this.stop();
    this.timer = setInterval(() => { this.poll(); }, intervalMs);
    (this.timer as { unref?: () => void }).unref?.();
  }

  stop(): void {
    if (this.timer !== undefined) clearInterval(this.timer);
    this.timer = undefined;
  }
}

const fmt = (n: number): string => (Number.isNaN(n) ? "-" : Number.isInteger(n) ? String(n) : n.toFixed(1));
const statsLine = (label: string, s: Stats, extra = ""): string =>
  `${label.padEnd(18)} n=${String(s.count).padStart(5)}  p50=${fmt(s.p50)}  p90=${fmt(s.p90)}  p99=${fmt(s.p99)}  max=${fmt(s.max)}${extra === "" ? "" : `  ${extra}`}`;

export function formatDigest(d: HostLogDigest): string[] {
  const rows = [
    `lines=${d.lines} ${JSON.stringify(d.byKind)}`,
    statsLine(HostLogKind.LoopLag, d.loopLag, `inFlightMax=${fmt(d.loopLagInFlightMax)}`),
    statsLine(LOOP_STALL_KIND, d.loopStall),
    statsLine(HostLogKind.LeaseWait, d.leaseWait, JSON.stringify(d.leaseWaitOutcomes)),
    statsLine(HostLogKind.LeaseHeld, d.leaseHeld),
    statsLine(HostLogKind.GitQueue, d.gitQueue, `queuedMax=${fmt(d.gitQueueMaxQueued)} timedOut=${d.gitQueueTimedOut}`),
    statsLine(HostLogKind.SlowTransaction, d.slowTransaction, `statementsMax=${fmt(d.slowTransactionMaxStatements)}`),
    statsLine(HostLogKind.SqlBusy, d.sqlBusy, `retriesSum=${d.sqlBusyRetriesSum} retriesMax=${fmt(d.sqlBusyRetriesMax)} ${JSON.stringify(d.sqlBusyOutcomes)}`),
    statsLine(HostLogKind.SlowRequest, d.slowRequest, JSON.stringify(d.slowRequestStatus)),
    `${HostLogKind.Memory.padEnd(18)} n=${String(d.memory.samples).padStart(5)}  rssMb last=${fmt(d.memory.rssMbLast)} max=${fmt(d.memory.rssMbMax)}  heapUsedMb last=${fmt(d.memory.heapUsedMbLast)} max=${fmt(d.memory.heapUsedMbMax)}  slope=${fmt(d.memory.heapSlopeMbPerHour)} MB/h`,
  ];
  if (d.syncRunningMax === d.syncRunningMax) rows.push(`syncRunning runningMs max=${fmt(d.syncRunningMax)}`);
  return rows;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const path = args.find((one, at) => !one.startsWith("--") && args[at - 1] !== "--since-ms");
  const sinceAt = args.indexOf("--since-ms");
  const sinceMs = sinceAt < 0 ? undefined : Number(args[sinceAt + 1]);
  if (path === undefined || (sinceMs !== undefined && !Number.isFinite(sinceMs))) {
    console.error("usage: bun scripts/stress/HostLogTail.ts <path> [--since-ms N] [--json]");
    process.exit(1);
  }
  if (!existsSync(path)) {
    console.error(`host-log-tail: no file ${path}`);
    process.exit(1);
  }
  const began = Date.now();
  console.log(`host-log-tail: reading ${path} (${statSync(path).size} bytes)`);
  const digest = digestHostLog(readFileSync(path, "utf8"), { sinceMs });
  if (args.includes("--json")) console.log(JSON.stringify(digest));
  else for (const row of formatDigest(digest)) console.log(row);
  console.log(`host-log-tail: done in ${((Date.now() - began) / 1000).toFixed(1)}s`);
}
