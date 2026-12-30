import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";

import type { StepContext } from "../../scripts/Golden";
import { APP_LIMITS, AppOutputBudget, appResourceProblem, awaitAppChild, forceAndConfirmAppChild, pumpAppOutput, recordAppResources } from "../../scripts/golden/AppShardRun";
import { APP_SHARD_FILES, APP_SOLO_FILES, AppShardEvidence, planAppShards, runAppShards } from "../../scripts/golden/AppShards";
import type { AppShard, AppShardResult } from "../../scripts/golden/AppShards";

const files = Array.from({ length: 19 }, (_, i) => `tests/app/nested/T${String(i).padStart(2, "0")}.test.tsx`);
const plan = (): AppShard[] => planAppShards([...APP_SOLO_FILES, ...files].reverse());
const context = (signal = new AbortController().signal): StepContext => ({ id: "G00-app", logPath: "unused.log", signal, log: () => undefined });
const pass = (): AppShardResult => ({ tests: { passed: 2, failed: 0, skipped: 1 } });
const one: AppShard = { id: "001", files: ["tests/app/A.test.ts"], solo: false };
const output = ["tests/app/A.test.ts:", "(pass) example", "1 pass", "0 fail", "Ran 1 test across 1 file. [10ms]"];

function evidence(lines: readonly string[], code = 0): AppShardResult {
  const proof = new AppShardEvidence(one);
  for (const line of lines) proof.line(line);
  return proof.finish(code);
}

describe("app shard discovery and ordering", () => {
  test("every discovered file appears exactly once, with bounded sorted groups and the three original solo processes last", () => {
    const shards = plan();
    expect(shards.map((s) => s.files.length)).toEqual([8, 8, 3, 1, 1, 1]);
    expect(shards.flatMap((s) => s.files)).toEqual([...files, ...APP_SOLO_FILES]);
    expect(shards.filter((s) => s.solo).map((s) => s.files[0])).toEqual([...APP_SOLO_FILES]);
    expect(shards.every((s) => s.files.length <= APP_SHARD_FILES)).toBe(true);
  });

  test.each([
    ["empty", [], 8],
    ["duplicate", [...APP_SOLO_FILES, ...APP_SOLO_FILES], 8],
    ["missing solo", [...files], 8],
    ["outside app", [...APP_SOLO_FILES, "tests/other/A.test.ts"], 8],
    ["parent traversal", [...APP_SOLO_FILES, "tests/app/../A.test.ts"], 8],
    ["helper", [...APP_SOLO_FILES, "tests/app/Helper.ts"], 8],
    ["unbounded batch", [...APP_SOLO_FILES], 9],
  ] as const)("refuses %s discovery", (_name, paths, size) => {
    expect(() => planAppShards(paths, size)).toThrow();
  });

  test("normalizes Windows paths and includes Bun spec/_test naming", () => {
    const extra = ["tests/app/Z.spec.jsx", "tests/app/B_test.js"];
    expect(planAppShards([...APP_SOLO_FILES, ...extra].map((p) => p.replaceAll("/", String.fromCharCode(92))))[0]?.files).toEqual([...extra].sort());
  });
});

describe("app shard completion evidence", () => {
  test("accepts a complete Bun summary, including skipped and todo tests", () => {
    expect(evidence([...output.slice(0, 2), "(skip) b", "(skip) c", "(todo) d", "1 pass", "0 fail", "2 skip", "1 todo", "Ran 4 tests across 1 file. [10ms]"])).toEqual({ tests: { passed: 1, failed: 0, skipped: 3 } });
  });

  test.each([
    ["no output", [], 0],
    ["no summary", output.slice(0, -1), 0],
    ["headings and summary without test outcomes", output.filter((line) => !line.startsWith("(pass)")), 0],
    ["invented aggregate pass", [...output.slice(0, 2), "2 pass", "0 fail", "Ran 2 tests across 1 file."], 0],
    ["missing file", output.slice(1), 0],
    ["unexpected file", ["tests/app/B.test.ts:", ...output.slice(1)], 0],
    ["repeated file", [output[0]!, ...output], 0],
    ["repeated counters", [...output, "1 pass"], 0],
    ["repeated summary", [...output, output.at(-1)!], 0],
    ["wrong test count", [...output.slice(0, -1), "Ran 2 tests across 1 file."], 0],
    ["wrong file count", [...output.slice(0, -1), "Ran 1 test across 2 files."], 0],
    ["nonzero exit", output, 9],
    ["failed heading", [...output, "(fail) example"], 0],
    ["unhandled diagnostic", [...output, "Unhandled error between tests"], 0],
    ["unhandled rejection", [...output, "Unhandled promise rejection"], 0],
    ["native rejection diagnostic", [...output, "UnhandledPromiseRejectionWarning"], 0],
    ["Bun error count", [...output, "1 error"], 0],
  ] as const)("fails closed on %s", (_name, lines, code) => {
    expect(evidence(lines, code).reason).toBeDefined();
  });

  test("Windows file headings and ANSI-coloured counters retain complete evidence", () => {
    const esc = String.fromCharCode(27);
    const lines = output.map((line) => `${esc}[32m${line.replaceAll("/", String.fromCharCode(92))}${esc}[0m`);
    expect(evidence(lines)).toEqual({ tests: { passed: 1, failed: 0, skipped: 0 } });
  });

  test("a child killed before its summary retains observed counts while failing incomplete evidence", () => {
    const result = evidence(["tests/app/A.test.ts:", "(pass) a", "(skip) b", "(fail) c [2ms]"], -1);
    expect(result.tests).toEqual({ passed: 1, failed: 1, skipped: 1 });
    expect(result.reason).toBeDefined();
  });

  test("an unhandled-error regression title alone is not a diagnostic", () => {
    expect(evidence(output.map((line) => line === "(pass) example" ? "(pass) rejects an unhandled error" : line)).reason).toBeUndefined();
  });
});

describe("sequential app shard execution", () => {
  test("awaits each process, continues ordinary failures, and aggregates every shard's counts", async () => {
    let active = 0;
    const visited: string[] = [];
    const result = await runAppShards(plan(), context(), async (shard) => {
      expect(active++).toBe(0);
      visited.push(shard.id);
      await Promise.resolve();
      active--;
      return shard.id === "002" ? { tests: { passed: 1, failed: 1, skipped: 0 }, reason: "failed test" } : pass();
    });
    expect(visited).toEqual(plan().map((s) => s.id));
    expect(result).toMatchObject({ status: "FAIL", tests: { passed: 11, failed: 1, skipped: 5 } });
  });

  test.each(["output limit", "resource limit", "timeout", "unconfirmed child exit"])("halts later processes on %s", async (reason) => {
    const visited: string[] = [];
    const result = await runAppShards(plan(), context(), async (shard) => {
      visited.push(shard.id);
      return { ...pass(), reason, halt: true };
    });
    expect(visited).toEqual(["001"]);
    expect(result).toMatchObject({ status: "FAIL", halt: true, tests: pass().tests });
    expect(result.reason).toContain("incomplete app plan 1/6");
  });

  test("cancellation between children prevents another spawn and retains completed counts", async () => {
    const abort = new AbortController();
    let calls = 0;
    const result = await runAppShards(plan(), context(abort.signal), async () => { calls++; abort.abort(); return pass(); });
    expect(calls).toBe(1);
    expect(result).toMatchObject({ status: "FAIL", halt: true, tests: pass().tests });
  });

  test("a missing runner result cannot pass or start the next process", async () => {
    let calls = 0;
    const result = await runAppShards(plan(), context(), async () => { calls++; return undefined as unknown as AppShardResult; });
    expect(calls).toBe(1);
    expect(result.status).toBe("FAIL");
  });
});

describe("bounded app output and resource samples", () => {
  const stream = (chunks: readonly string[]): ReadableStream<Uint8Array> => new ReadableStream({
    start(controller) { for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk)); controller.close(); },
  });

  test("split chunks, CRLF and the final unterminated line are delivered once", async () => {
    const lines: string[] = [];
    let bytes = 0;
    await pumpAppOutput(stream(["a\r", "\nb", "\nc"]), (n) => { bytes += n; }, (line) => lines.push(line));
    expect(lines).toEqual(["a", "b", "c"]);
    expect(bytes).toBe(6);
  });

  test.each(["x".repeat(APP_LIMITS.lineBytes + 1), String.fromCharCode(0x754c).repeat(APP_LIMITS.lineBytes / 2)])("rejects an oversized line without retaining it", async (text) => {
    await expect(pumpAppOutput(stream([text]), () => undefined, () => undefined)).rejects.toThrow("line limit");
  });

  test("claims byte budget before emitting diagnostics", async () => {
    const lines: string[] = [];
    await expect(pumpAppOutput(stream(["must not log"]), () => { throw new Error("byte limit"); }, (s) => lines.push(s))).rejects.toThrow("byte limit");
    expect(lines).toEqual([]);
  });

  test("cancels a pipe that never closes", async () => {
    const abort = new AbortController();
    let cancelled = false;
    const pipe = new ReadableStream<Uint8Array>({ cancel() { cancelled = true; } });
    const draining = pumpAppOutput(pipe, () => undefined, () => undefined, abort.signal);
    abort.abort();
    await draining;
    expect(cancelled).toBe(true);
  });

  test.each([
    [APP_LIMITS.freeMemoryBytes, APP_LIMITS.freeDiskBytes, APP_LIMITS.childRssBytes, undefined],
    [APP_LIMITS.freeMemoryBytes - 1, APP_LIMITS.freeDiskBytes, 0, "app host free memory limit"],
    [APP_LIMITS.freeMemoryBytes, APP_LIMITS.freeDiskBytes - 1, 0, "app free disk limit"],
    [APP_LIMITS.freeMemoryBytes, APP_LIMITS.freeDiskBytes, APP_LIMITS.childRssBytes + 1, "app child RSS limit"],
    [Number.NaN, APP_LIMITS.freeDiskBytes, 0, "unreadable app resource sample"],
  ] as const)("resource sample %d/%d/%d", (memory, disk, rss, problem) => {
    expect(appResourceProblem(memory, disk, rss)).toBe(problem);
  });
});

describe("app process shutdown and shared output budget", () => {
  test("both streams share a shard cap, and resetting a shard retains the suite cap", () => {
    const budget = new AppOutputBudget();
    budget.beginShard();
    budget.claim(APP_LIMITS.shardOutputBytes / 2);
    budget.claim(APP_LIMITS.shardOutputBytes / 2);
    expect(() => budget.claim(1)).toThrow("byte limit");
    const suite = new AppOutputBudget();
    for (let i = 0; i < APP_LIMITS.suiteOutputBytes / APP_LIMITS.shardOutputBytes; i++) {
      suite.beginShard();
      suite.claim(APP_LIMITS.shardOutputBytes);
    }
    suite.beginShard();
    expect(() => suite.claim(1)).toThrow("byte limit");
  });

  test("a stopped child keeps ownership until exit or the bounded grace expires", async () => {
    let fire: () => void = () => undefined;
    let stop: () => void = () => undefined;
    let cancelled = false;
    const stopped = new Promise<void>((done) => { stop = done; });
    const done = new Promise<number>(() => undefined);
    let settled = false;
    const waiting = awaitAppChild(done, stopped, (fn, ms) => {
      expect(ms).toBe(APP_LIMITS.exitGraceMs);
      fire = fn;
      return () => { cancelled = true; };
    }).then((code) => { settled = true; return code; });
    stop();
    await Promise.resolve();
    expect(settled).toBe(false);
    fire();
    expect(await waiting).toBeUndefined();
    expect(cancelled).toBe(true);
  });

  test("an acknowledged child exit cancels its pending shutdown deadline", async () => {
    let exit: (code: number) => void = () => undefined;
    let cancelled = false;
    const done = new Promise<number>((resolve) => { exit = resolve; });
    const waiting = awaitAppChild(done, Promise.resolve(), () => () => { cancelled = true; });
    await Promise.resolve();
    exit(7);
    expect(await waiting).toBe(7);
    expect(cancelled).toBe(true);
  });
});

test("a second file heading cannot borrow another file's observed results", () => {
  const proof = new AppShardEvidence({ id: "two", files: ["tests/app/A.test.ts", "tests/app/B.test.ts"], solo: false });
  for (const line of [...output.slice(0, 2), "tests/app/B.test.ts:", "1 pass", "0 fail", "Ran 1 test across 2 files."]) proof.line(line);
  expect(proof.finish(0).reason).toContain("missing file results: tests/app/B.test.ts");
});

describe("Bun skip recaps", () => {
  const recap = readFileSync(join(import.meta.dir, "fixtures/GoldenSkipRecap.txt"), "utf8").trim().split(/\r?\n/);
  function collect(tail: readonly string[], skipped = 14): AppShardResult {
    const proof = new AppShardEvidence(one);
    proof.line(one.files[0] + ":");
    for (const line of recap.slice(1)) proof.line(line); // Original per-file outcomes.
    for (const line of tail) proof.line(line);
    for (const line of ["0 pass", `${skipped} skip`, "0 fail", `Ran ${skipped} tests across 1 file.`]) proof.line(line);
    return proof.finish(0);
  }
  test("the real 14-entry recap is validated without counting its outcomes twice", () => {
    expect(collect(recap)).toEqual({ tests: { passed: 0, failed: 0, skipped: 14 } });
  });
  test.each([
    ["wrong recap length", ["13 tests skipped:", ...recap.slice(1)], 14],
    ["unknown recap entry", [...recap.slice(0, -1), "(skip) not an observed test"], 14],
    ["duplicate recap entry", [...recap, recap[1]!], 14],
    ["conflicting aggregate", recap, 15],
  ] as const)("recap does not hide %s", (_name, lines, count) => {
    expect(collect(lines, count).reason).toBeDefined();
  });
  test("Build.test.ts default skip stays one result when Bun recaps it", () => {
    const proof = new AppShardEvidence({ id: "build", files: ["tests/app/Build.test.ts"], solo: false });
    for (const line of ["tests/app/Build.test.ts:", "(skip) vite build > completes and writes index.html with its scripts", "1 test skipped:", "(skip) vite build > completes and writes index.html with its scripts", "0 pass", "1 skip", "0 fail", "Ran 1 test across 1 file."]) proof.line(line);
    expect(proof.finish(0)).toEqual({ tests: { passed: 0, failed: 0, skipped: 1 } });
  });
});

test("forced termination waits for pipe EOF after the process has already exited", async () => {
  let closePipe: () => void = () => undefined;
  const pipes = new Promise<void>((done) => { closePipe = done; });
  const done = Promise.all([Promise.resolve(137), pipes]).then(([code]) => code);
  let forces = 0;
  let settled = false;
  const cleanup = forceAndConfirmAppChild(done, () => { forces++; }).then((code) => { settled = true; return code; });
  await Promise.resolve();
  expect(forces).toBe(1);
  expect(settled).toBe(false);
  closePipe();
  expect(await cleanup).toBe(137);
});

test("unconfirmed force termination retries within two bounded grace periods", async () => {
  const deadlines: Array<() => void> = [];
  let forces = 0;
  const neverClosed = new Promise<number>(() => undefined);
  const failure = forceAndConfirmAppChild(neverClosed, () => { forces++; }, (fire) => { deadlines.push(fire); return () => undefined; }).then(() => "unexpected success", (error: unknown) => String(error));
  for (let i = 0; i < 5; i++) await Promise.resolve();
  expect(forces).toBe(1);
  deadlines.shift()?.();
  for (let i = 0; i < 8; i++) await Promise.resolve();
  expect(forces).toBe(2);
  deadlines.shift()?.();
  expect(await failure).toContain("unconfirmed after two attempts");
});

test("a capped output stream discards bytes but cannot confirm drain before real EOF", async () => {
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  const stream = new ReadableStream<Uint8Array>({ start(c) { controller = c; } });
  let failure = "";
  let drained = false;
  const reading = pumpAppOutput(stream, () => { throw new Error("byte cap"); }, () => { throw new Error("must not log"); }, undefined, (error) => { failure = String(error); }).then(() => { drained = true; });
  controller?.enqueue(new TextEncoder().encode("too much"));
  for (let i = 0; i < 4; i++) await Promise.resolve();
  expect(failure).toContain("byte cap");
  expect(drained).toBe(false);
  controller?.close();
  await reading;
  expect(drained).toBe(true);
});

test("resource evidence distinguishes host pressure, child growth and runner growth without inventing missing RSS", () => {
  const before = recordAppResources(undefined, { hostFreeBytes: 3000, diskFreeBytes: 9000, runnerRssBytes: 100 });
  expect(before.childSamples).toBe(0);
  expect(before.childRssMaxBytes).toBeUndefined();
  const active = recordAppResources(before, { hostFreeBytes: 900, diskFreeBytes: 8800, runnerRssBytes: 120, childRssBytes: 400 });
  const peak = recordAppResources(active, { hostFreeBytes: 800, diskFreeBytes: 8700, runnerRssBytes: 110, childRssBytes: 600 });
  const closed = recordAppResources(peak, { hostFreeBytes: 2200, diskFreeBytes: 8700, runnerRssBytes: 105, afterExit: true });
  expect(closed).toMatchObject({
    samples: 4, childSamples: 2,
    hostFreeFirstBytes: 3000, hostFreeMinBytes: 800, hostFreeLastBytes: 2200, hostFreeAfterExitBytes: 2200,
    runnerRssFirstBytes: 100, runnerRssMaxBytes: 120, runnerRssLastBytes: 105,
    childRssFirstBytes: 400, childRssLastBytes: 600, childRssMaxBytes: 600, diskFreeMinBytes: 8700,
  });
});
