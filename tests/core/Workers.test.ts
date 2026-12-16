import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { WORKERS, WorkerId, WorkerMissingError, findWorker, workerEnvName, workerUrl } from "@agent-harness/core/Workers";
import { grepScan } from "@agent-harness/sessions/search/Grep";

// The worker registry (docs/BUNDLE_CONTRACT.md): one table, found beside the program's entry in a bundle, beside the caller from the sources.
const dir = mkdtempSync(join(tmpdir(), "workers-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const from = pathToFileURL(join(dir, "engine.js")).href;
const touch = (name: string): string => {
  writeFileSync(join(dir, name), "");
  return pathToFileURL(join(dir, name)).href;
};

describe("findWorker", () => {
  test("is null when nothing is beside the caller", () => {
    expect(findWorker(WorkerId.Grep, from, {})).toBeNull();
  });

  test.each([
    [WorkerId.Grep, "GrepWorker.js"],
    [WorkerId.Extractor, "Worker.js"],
  ])("%s: finds %s beside a script bundle", (id, file) => {
    const url = touch(file);
    expect(findWorker(id, from, {})).toBe(url);
  });

  test("finds the registered sibling source from a checkout", () => {
    const sibling = touch("ExtractWorker.ts");
    rmSync(join(dir, "Worker.js"));
    expect(findWorker(WorkerId.Extractor, from, {})).toBe(sibling);
  });

  test("inside an executable names <Name>.ts beside it, without looking for the file", () => {
    expect(findWorker(WorkerId.Grep, "file:///$bunfs/root/sidecar.exe", {})).toBe("file:///$bunfs/root/GrepWorker.ts");
  });

  test("the environment override wins, and a missing file is a WorkerMissingError that names the variable", () => {
    const other = touch("elsewhere.js");
    expect(findWorker(WorkerId.Grep, from, { [workerEnvName(WorkerId.Grep)]: other })).toBe(other);
    expect(() => findWorker(WorkerId.Grep, from, { [workerEnvName(WorkerId.Grep)]: join(dir, "nope.js") })).toThrow(/AGENT_HARNESS_WORKER_GREP/);
  });
});

describe("workerUrl", () => {
  test("throws a WorkerMissingError that names the file and the build flag", () => {
    const empty = pathToFileURL(join(mkdtempSync(join(dir, "e-")), "engine.js")).href;
    expect(() => workerUrl(WorkerId.Grep, empty)).toThrow(WorkerMissingError);
    expect(() => workerUrl(WorkerId.Grep, empty)).toThrow(/GrepWorker\.js.*--registered-workers/);
  });

  test("every registered worker has a source file in the repository", async () => {
    for (const entry of WORKERS) {
      expect(await Bun.file(join(import.meta.dir, "../..", entry.source)).exists()).toBe(true);
    }
  });
});

describe("grepScan", () => {
  test("runs from the sources", async () => {
    const scanned = await grepScan(["one apple", "two pears"], (text) => text, /app+le/, { rows: 10, timeoutMs: 5000 }, 5);
    expect(scanned.matches.map((m) => m.item)).toEqual(["one apple"]);
  });

  test("a worker that cannot start fails loudly, naming the file, and does not hang or report a timeout", async () => {
    const bad = join(dir, "broken.js");
    writeFileSync(bad, "throw new Error('boom');");
    process.env[workerEnvName(WorkerId.Grep)] = bad;
    try {
      const started = performance.now();
      await expect(grepScan(["a"], (text) => text, /a/, { rows: 10, timeoutMs: 20_000 }, 5)).rejects.toThrow(/search worker failed.*broken\.js/s);
      expect(performance.now() - started).toBeLessThan(10_000);
    } finally {
      delete process.env[workerEnvName(WorkerId.Grep)];
    }
  });

  test("a missing override file is refused before any worker starts", async () => {
    process.env[workerEnvName(WorkerId.Grep)] = join(dir, "missing.js");
    try {
      await expect(grepScan(["a"], (text) => text, /a/, { rows: 10, timeoutMs: 1000 }, 5)).rejects.toThrow(/does not exist/);
    } finally {
      delete process.env[workerEnvName(WorkerId.Grep)];
    }
  });
});
