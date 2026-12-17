// `bun scripts/PerfProbe.ts --name <slug>`: measure one running parallel desktop instance (scripts/DesktopParallel.ts) as numbers, so branches can be compared.
//
//   bun scripts/PerfProbe.ts --name <slug> [--n 60] [--concurrency 12] [--rounds 3] [--port P] [--token T] [--json]
//
// What it does, in order, each step with a limit (`STALE: <step>`):
//   1. finds the engine port: `--port`, else `connection.json` in the instance's state folder, else the listening port of the engine process (its command line names the instance's data folder).
//   2. fires N concurrent `GET /healthz` calls (no token needed: the cheapest call the engine answers) in rounds, and prints p50, p95, max.
//   3. with a token (`--token`, `AGENT_HARNESS_PROBE_TOKEN`, or `token` in connection.json) also times `GET /api/v1/harness/meta` and the workspace lookup `GET /api/v1/harness/workspace/folders` the same way.
//      The managed desktop gives its token to the window only, so without one these two are reported as `skipped`.
//   4. reads `<data>/logs/host.log` (when the instance's build writes it) and prints the count, p50, p95 and max of `loop_lag` lines, and the count of `slow_request` lines, since the start of the probe.
// The probe only reads: it never changes the instance or its data folder.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { instancePaths, validateSlug, type RunRecord } from "./DesktopParallel";

const STEP_LIMIT_MS = 30_000;

// ---------- pure parts ----------

/** Nearest-rank percentile of `values` (any order); NaN for no values. */
export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))]!;
}

export type Summary = { readonly count: number; readonly errors: number; readonly p50: number; readonly p95: number; readonly max: number };

export function summarize(latenciesMs: readonly number[], errors = 0): Summary {
  return { count: latenciesMs.length, errors, p50: percentile(latenciesMs, 50), p95: percentile(latenciesMs, 95), max: latenciesMs.length === 0 ? Number.NaN : Math.max(...latenciesMs) };
}

export type HostLogDigest = { readonly lines: number; readonly loopLag: Summary; readonly slowRequests: Summary; readonly byKind: Readonly<Record<string, number>> };

const MS_FIELDS = ["lag_ms", "ms", "max_ms", "duration_ms", "elapsed_ms", "lagMs"] as const;
const msOf = (line: Record<string, unknown>): number | undefined => {
  for (const field of MS_FIELDS) {
    const value = line[field];
    if (typeof value === "number" && Number.isFinite(value)) return value;
  }
  return undefined;
};

/** Digest of host log text (JSON lines `{"t":"<ISO>","kind":...}`): only lines at or after `sinceMs` (epoch) count; a line that is not JSON is skipped. */
export function digestHostLog(text: string, sinceMs: number): HostLogDigest {
  const lag: number[] = [];
  const slow: number[] = [];
  const byKind: Record<string, number> = {};
  let lines = 0;
  for (const raw of text.split("\n")) {
    if (raw.trim() === "") continue;
    let line: Record<string, unknown>;
    try {
      line = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      continue;
    }
    const at = typeof line.t === "string" ? Date.parse(line.t) : Number.NaN;
    if (!(at >= sinceMs)) continue;
    lines++;
    const kind = typeof line.kind === "string" ? line.kind : "?";
    byKind[kind] = (byKind[kind] ?? 0) + 1;
    const ms = msOf(line);
    if (ms !== undefined && kind === "loop_lag") lag.push(ms);
    if (ms !== undefined && kind === "slow_request") slow.push(ms);
  }
  return { lines, loopLag: summarize(lag), slowRequests: summarize(slow), byKind };
}

export function parseProbeFlags(argv: readonly string[]): { name: string; n: number; concurrency: number; rounds: number; port?: number; token?: string; json: boolean } {
  const value = (name: string): string | undefined => {
    const at = argv.indexOf(name);
    return at < 0 ? undefined : argv[at + 1];
  };
  const num = (name: string, fallback: number): number => {
    const raw = value(name);
    if (raw === undefined) return fallback;
    if (!/^\d+$/.test(raw) || Number(raw) < 1 || Number(raw) > 100_000) throw new Error(`${name} must be a positive integer, got "${raw}"`);
    return Number(raw);
  };
  return { name: validateSlug(value("--name")), n: num("--n", 60), concurrency: num("--concurrency", 12), rounds: num("--rounds", 3), port: value("--port") === undefined ? undefined : num("--port", 0), token: value("--token"), json: argv.includes("--json") };
}

/** Run `total` calls with at most `concurrency` in flight; returns the latencies of the calls that answered 2xx and the count of the others. */
export async function runLoad(total: number, concurrency: number, call: () => Promise<boolean>, now: () => number = performance.now.bind(performance), latencies: number[] = []): Promise<Summary> {
  let errors = 0;
  let issued = 0;
  const worker = async (): Promise<void> => {
    while (issued < total) {
      issued++;
      const began = now();
      let ok = false;
      try {
        ok = await call();
      } catch {
        ok = false;
      }
      if (ok) latencies.push(now() - began);
      else errors++;
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, total) }, worker));
  return summarize(latencies, errors);
}

// ---------- effects ----------

/** The listening ports of processes whose command line names `dataDir` (the engine runs with `--data <dir>`). */
function discoverPort(dataDir: string): number | undefined {
  const needle = dataDir.replaceAll("\\", "/").toLowerCase();
  const script = `$n='${needle.replaceAll("'", "''")}'; $ids = Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine.Replace('\\','/').ToLower().Contains($n) } | ForEach-Object { $_.ProcessId }; if ($ids) { Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object { $ids -contains $_.OwningProcess -and $_.LocalAddress -eq '127.0.0.1' } | ForEach-Object { $_.LocalPort } }`;
  const out = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { encoding: "utf8", timeout: 15_000 });
  const ports = out.stdout.split(/\s+/).filter((one) => /^\d+$/.test(one)).map(Number);
  return ports[0];
}

const fmt = (n: number): string => (Number.isNaN(n) ? "-" : n.toFixed(1));
const line = (label: string, s: Summary): string => `${label.padEnd(34)} n=${String(s.count).padStart(4)} err=${s.errors}  p50=${fmt(s.p50)}ms  p95=${fmt(s.p95)}ms  max=${fmt(s.max)}ms`;

async function limited<T>(step: string, work: Promise<T>): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stale = new Promise<undefined>((done) => {
    timer = setTimeout(() => {
      console.error(`STALE: ${step}`);
      done(undefined);
    }, STEP_LIMIT_MS);
  });
  try {
    return await Promise.race([work, stale]);
  } finally {
    clearTimeout(timer);
  }
}

async function main(): Promise<number> {
  const flags = parseProbeFlags(process.argv.slice(2));
  const paths = instancePaths(flags.name, process.env);
  if (!existsSync(paths.runFile)) throw new Error(`no instance "${flags.name}" (no ${paths.runFile}); start it with bun run app:desktop:parallel -- --name ${flags.name}`);
  const record = JSON.parse(readFileSync(paths.runFile, "utf8")) as RunRecord;
  const connectionFile = join(paths.stateDir, "connection.json");
  const connection = existsSync(connectionFile) ? (JSON.parse(readFileSync(connectionFile, "utf8")) as { port?: number; token?: string }) : {};
  const token = flags.token ?? process.env.AGENT_HARNESS_PROBE_TOKEN ?? connection.token;
  const port = flags.port ?? connection.port ?? discoverPort(record.dataDir);
  if (port === undefined) throw new Error("the engine port was not found: is the app window open and the engine started? (or give --port)");
  const base = `http://127.0.0.1:${port}`;
  console.log(`probe: instance ${flags.name}, engine ${base}, ${flags.n} calls x ${flags.rounds} rounds, concurrency ${flags.concurrency}, token ${token === undefined ? "none" : "given"}`);
  const startedAt = Date.now();
  const results: Record<string, Summary | "skipped"> = {};
  const get = (path: string, auth: boolean) => async (): Promise<boolean> => (await fetch(`${base}${path}`, { headers: auth && token !== undefined ? { authorization: `Bearer ${token}` } : {}, signal: AbortSignal.timeout(10_000) }).then(async (r) => { await r.arrayBuffer(); return r.ok; }));
  const plan: [string, string, boolean][] = [["healthz", "/healthz", false], ["meta", "/api/v1/harness/meta", true], ["workspace lookup", "/api/v1/harness/workspace/folders", true]];
  for (const [label, path, auth] of plan) {
    if (auth && token === undefined) {
      results[label] = "skipped";
      console.log(`${label.padEnd(34)} skipped (no token)`);
      continue;
    }
    const latencies: number[] = [];
    let errors = 0;
    for (let round = 1; round <= flags.rounds; round++) {
      const began = Date.now();
      const own: number[] = [];
      const summary = await limited(`${label} round ${round}`, runLoad(flags.n, flags.concurrency, get(path, auth), undefined, own));
      if (summary === undefined) { errors += flags.n; continue; }
      latencies.push(...own);
      errors += summary.errors;
      console.log(`  ${label} round ${round}: p50=${fmt(summary.p50)}ms p95=${fmt(summary.p95)}ms err=${summary.errors} (${((Date.now() - began) / 1000).toFixed(1)}s)`);
    }
    const final = summarize(latencies, errors);
    results[label] = final;
    console.log(line(label, final));
  }
  const hostLog = record.hostLog;
  let digest: HostLogDigest | "absent" = "absent";
  if (existsSync(hostLog) && statSync(hostLog).size > 0) {
    digest = digestHostLog(readFileSync(hostLog, "utf8"), startedAt);
    console.log(line("host.log loop_lag (during probe)", digest.loopLag));
    console.log(line("host.log slow_request (during probe)", digest.slowRequests));
    console.log(`host.log lines during probe: ${digest.lines} ${JSON.stringify(digest.byKind)}`);
  } else {
    console.log(`host.log: not written by this build (${hostLog}); event-loop lag unavailable`);
  }
  if (flags.json) console.log(JSON.stringify({ instance: flags.name, port, results, hostLog: digest }));
  return 0;
}

if (import.meta.main) {
  try {
    process.exit(await main());
  } catch (error) {
    console.error(`perf-probe: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
