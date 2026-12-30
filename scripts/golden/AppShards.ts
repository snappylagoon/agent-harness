import type { StepContext, StepResult, TestCounts } from "../Golden";

export const APP_SHARD_FILES = 8;
export const APP_SOLO_FILES = [
  "tests/app/Ui.test.tsx",
  "tests/app/AutomationUi.test.tsx",
  "tests/app/AutomationHostUi.test.tsx",
] as const;
export const APP_TEST_FILE = /(?:[._](?:test|spec))\.[cm]?[jt]sx?$/;
export type AppShard = { id: string; files: readonly string[]; solo: boolean };

/** Stable adjacent batches, followed by the existing solo files in their original order. */
export function planAppShards(paths: readonly string[], size = APP_SHARD_FILES): AppShard[] {
  if (!Number.isSafeInteger(size) || size < 1 || size > APP_SHARD_FILES) throw new Error("app shard size must be 1..8");
  const files = paths.map((p) => p.replaceAll("\\", "/")).sort();
  if (new Set(files).size !== files.length || files.some((p) => !p.startsWith("tests/app/") || p.split("/").includes("..") || !APP_TEST_FILE.test(p))) {
    throw new Error("invalid or duplicate app test discovery");
  }
  for (const solo of APP_SOLO_FILES) if (!files.includes(solo)) throw new Error(`missing solo app file: ${solo}`);
  const solos: ReadonlySet<string> = new Set(APP_SOLO_FILES);
  const grouped = files.filter((p) => !solos.has(p));
  const shards: AppShard[] = [];
  const add = (batch: readonly string[], solo: boolean): void => { shards.push({ id: String(shards.length + 1).padStart(3, "0"), files: batch, solo }); };
  for (let i = 0; i < grouped.length; i += size) add(grouped.slice(i, i + size), false);
  for (const solo of APP_SOLO_FILES) add([solo], true);
  return shards;
}

const emptyCounts = (): TestCounts => ({ passed: 0, failed: 0, skipped: 0 });
export type AppShardResult = { tests: TestCounts; reason?: string; halt?: boolean };

/** Streaming evidence, independent of how much diagnostic text can be retained. */
export class AppShardEvidence {
  private readonly files = new Set<string>();
  private readonly counts = emptyCounts();
  private readonly observed = emptyCounts();
  private readonly fileResults = new Map<string, number>();
  private readonly failedHeadings = new Set<string>();
  private currentFile = "";
  private readonly skipNames = new Map<string, number>();
  private recap: { expected: number; names: Map<string, number>; seen: number } | undefined;
  private readonly counters = new Set<string>();
  private summary: { tests: number; files: number } | undefined;
  private problem: string | undefined;

  constructor(private readonly shard: AppShard) {}

  line(raw: string): void {
    const line = raw.replace(/\x1b\[[0-9;]*m/g, "").trim();
    const path = line.replaceAll("\\", "/");
    if (path.endsWith(":")) {
      const file = path.slice(path.indexOf("tests/app/"), -1);
      if (path.includes("tests/app/") && APP_TEST_FILE.test(file)) {
        if (!this.shard.files.includes(file) || this.files.has(file)) this.problem = "unexpected or repeated file heading";
        this.files.add(file);
        this.currentFile = file;
      }
    }
    const recap = /^([0-9]+) tests? skipped:$/.exec(line);
    if (recap) {
      if (this.recap) this.problem = "repeated skip recap";
      this.recap = { expected: Number(recap[1]), names: new Map(), seen: 0 };
      return;
    }
    const heading = /^\((pass|fail|skip|todo)\) (.*?)(?: \[[0-9.]+m?s\])?$/.exec(line);
    if (heading) {
      if (this.recap) {
        const name = heading[2] as string;
        const seen = (this.recap.names.get(name) ?? 0) + 1;
        this.recap.names.set(name, seen);
        this.recap.seen++;
        if (heading[1] !== "skip" || seen > (this.skipNames.get(name) ?? 0)) this.problem = "conflicting skip recap";
        return;
      }
      if (heading[1] === "skip") this.skipNames.set(heading[2] as string, (this.skipNames.get(heading[2] as string) ?? 0) + 1);
      const key = heading[1] === "pass" ? "passed" : heading[1] === "fail" ? "failed" : "skipped";
      const identity = `${this.currentFile}:${heading[2]}`;
      if (!this.shard.files.includes(this.currentFile)) this.problem = "test outcome without assigned file";
      if (key !== "failed" || !this.failedHeadings.has(identity)) {
        this.observed[key]++;
        this.fileResults.set(this.currentFile, (this.fileResults.get(this.currentFile) ?? 0) + 1);
      }
      if (key === "failed") this.failedHeadings.add(identity);
    }
    const count = /^(\d+)\s+(pass|fail|skip|todo)\b/.exec(line);
    if (count) {
      const word = count[2] as string;
      if (this.counters.has(word)) this.problem = "repeated Bun counters";
      this.counters.add(word);
      const key = word === "pass" ? "passed" : word === "fail" ? "failed" : "skipped";
      this.counts[key] += Number(count[1]);
    }
    const summary = /^Ran (\d+) tests? across (\d+) files?\./.exec(line);
    if (summary) {
      if (this.summary !== undefined) this.problem = "repeated Bun summary";
      this.summary = { tests: Number(summary[1]), files: Number(summary[2]) };
    }
    // Test titles can name an unhandled-error regression. Diagnostics cannot be ignored.
    if (!/^\((pass|fail|skip|todo)\)/.test(line) && /unhandled[\s_-]*(?:error|promise[\s_-]*rejection|rejection)|^[1-9]\d* errors?\b/i.test(line)) this.problem = "unhandled error";
    if (/^\(fail\)/.test(line)) this.problem ??= "failed test";
  }

  finish(exitCode: number): AppShardResult {
    const total = this.counts.passed + this.counts.failed + this.counts.skipped;
    const missing = this.shard.files.filter((p) => !this.files.has(p) || !this.fileResults.has(p));
    const reason = this.problem ?? (exitCode !== 0 ? `exit ${exitCode}` : undefined)
      ?? (missing.length > 0 ? `missing file results: ${missing.join(", ")}` : undefined)
      ?? (!this.summary || !this.counters.has("pass") || !this.counters.has("fail") || this.summary.files !== this.shard.files.length || this.summary.tests !== total || total === 0 ? "missing or inconsistent Bun summary" : undefined)
      ?? (["passed", "failed", "skipped"].some((key) => this.counts[key as keyof TestCounts] !== this.observed[key as keyof TestCounts]) ? "Bun counters disagree with observed results" : undefined)
      ?? (this.recap && (this.recap.seen !== this.recap.expected || this.recap.expected !== [...this.skipNames.values()].reduce((a, b) => a + b, 0)) ? "incomplete skip recap" : undefined)
      ?? (this.counts.failed > 0 ? "failed test counters" : undefined);
    // A killed child has no counters: retain progress without treating it as completion.
    return { tests: { ...(this.summary === undefined ? this.observed : this.counts) }, ...(reason === undefined ? {} : { reason }) };
  }
}

export type AppShardRunner = (shard: AppShard, ctx: StepContext) => Promise<AppShardResult>;

export async function runAppShards(shards: readonly AppShard[], ctx: StepContext, run: AppShardRunner): Promise<StepResult> {
  const tests = emptyCounts();
  const failures: string[] = [];
  if (shards.length === 0) return { status: "FAIL", tests, reason: "empty app shard plan", halt: true };
  let completed = 0;
  for (const shard of shards) {
    if (ctx.signal.aborted) return { status: "FAIL", tests, reason: `app shards cancelled after ${completed}/${shards.length}`, halt: true };
    ctx.log(`APP SHARD ${shard.id} START ${completed + 1}/${shards.length} files=${shard.files.length} solo=${shard.solo} ${shard.files.join(" ")}`);
    let result: AppShardResult;
    try { result = await run(shard, ctx); }
    catch (error) { result = { tests: emptyCounts(), reason: `runner threw: ${String(error)}`, halt: true }; }
    if (!result || !result.tests || ![result.tests.passed, result.tests.failed, result.tests.skipped].every((n) => Number.isSafeInteger(n) && n >= 0)) {
      result = { tests: emptyCounts(), reason: "missing or invalid shard result", halt: true };
    } else if (result.reason === undefined && result.tests.passed + result.tests.failed + result.tests.skipped === 0) {
      result = { ...result, reason: "empty shard result", halt: true };
    }
    for (const key of ["passed", "failed", "skipped"] as const) tests[key] += result.tests[key];
    completed++;
    ctx.log(`APP SHARD ${shard.id} END ${result.reason === undefined ? "PASS" : "FAIL"} tests=${result.tests.passed}/${result.tests.failed}/${result.tests.skipped}${result.reason === undefined ? "" : ` ${result.reason}`}`);
    if (result.reason !== undefined) failures.push(`${shard.id}: ${result.reason}`);
    if (result.halt || ctx.signal.aborted) return { status: "FAIL", tests, reason: `incomplete app plan ${completed}/${shards.length}: ${result.reason ?? "cancelled"}`, halt: true };
  }
  return { status: failures.length > 0 ? "FAIL" : "PASS", tests, ...(failures.length > 0 ? { reason: failures.slice(0, 5).join("; ") } : {}) };
}
