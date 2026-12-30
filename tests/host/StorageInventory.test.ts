import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { link, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { performance } from "node:perf_hooks";
import { dirname, join, parse } from "node:path";

import { inventoryStorage, STORAGE_INVENTORY_LIMITS } from "@agent-harness/host/StorageInventory";
import { createStorageProducerRegistry, hostStorageProducers } from "@agent-harness/host/StorageProducers";
import type { StorageProducer } from "@agent-harness/host/StorageProducers";

const temporary: string[] = [];
const nowMs = 2_000_000_000_000;
const registry = createStorageProducerRegistry(hostStorageProducers());
afterEach(async () => {
  for (const root of temporary.splice(0)) await rm(root, { force: true, recursive: true });
});
async function fixture(): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), "storage-inventory-")));
  temporary.push(root);
  return root;
}
async function file(root: string, path: string, ageMs: number, content = "abc"): Promise<void> {
  const absolute = join(root, path);
  await mkdir(dirname(absolute), { recursive: true });
  await writeFile(absolute, content);
  const modified = new Date(nowMs - ageMs);
  await utimes(absolute, modified, modified);
}
function scan(root: string) {
  return inventoryStorage({ roots: [{ id: "data", path: root }], registry, nowMs });
}
const base: StorageProducer = {
  id: "cache", label: "Cache", rootId: "data", prefix: "cache", classification: "cache",
  retention: { kind: "age", maxAgeMs: 1000 },
};

describe("storage producer registry", () => {
  test.each(["../cache", "/cache", "cache//child", "C:/cache", "cache/./child", "cache/../child", "cache\child"])(
    "rejects unsafe prefix %s", prefix => {
      expect(() => createStorageProducerRegistry([{ ...base, prefix }])).toThrow();
    });
  test("rejects duplicate identities and overlapping ownership", () => {
    expect(() => createStorageProducerRegistry([base, base])).toThrow();
    expect(() => createStorageProducerRegistry([base, { ...base, id: "case_alias", prefix: "CACHE" }])).toThrow();
    expect(() => createStorageProducerRegistry([base, { ...base, id: "nested", prefix: "cache/nested" }])).toThrow();
    expect(() => createStorageProducerRegistry([{ ...base, retention: { kind: "age", maxAgeMs: -1 } }])).toThrow();
  });
  test("snapshots retention and only matches declared file shape", () => {
    const retention = { kind: "age" as const, maxAgeMs: 1000 };
    const snapshot = createStorageProducerRegistry([{ ...base, retention }]);
    retention.maxAgeMs = 0;
    expect(snapshot.classify("data", "cache/a")?.retention).toEqual({ kind: "age", maxAgeMs: 1000 });
    expect(registry.classify("data", "tool-output/session/bash-1.txt")?.id).toBe("tool_output");
    for (const path of ["tool-output/s/foreign.txt", "tool-output/other.txt", "tool-output/s/a/b.txt", "tool-output/s/a.db", "tool-output-old/s/a.txt"]) {
      expect(registry.classify("data", path)).toBeUndefined();
    }
  });
});

describe("read-only storage inventory", () => {
  test.each([
    ["tool-output/s/bash-old.txt", 604_800_001, "transient", "candidate", "retention_expired"],
    ["tool-output/s/bash-boundary.txt", 604_800_000, "transient", "protected", "within_retention"],
    ["tool-output/s/bash-new.txt", 0, "transient", "protected", "within_retention"],
    ["tool-output/s/bash-future.txt", -1000, "transient", "protected", "invalid_metadata"],
    ["speech/models/revision/model.bin", 999_999_999, "persistent", "protected", "protected_classification"],
    ["database.sqlite", 999_999_999, "unknown", "protected", "unknown_producer"],
    ["tool-output/unrecognized.bin", 999_999_999, "unknown", "protected", "unknown_producer"],
  ] as const)("classifies and retains %s", async (path, ageMs, classification, kind, reason) => {
    const root = await fixture();
    await file(root, path, ageMs);
    const result = await scan(root);
    expect(result.status).toBe("complete");
    expect(result.files).toHaveLength(1);
    expect(result.files[0]).toMatchObject({ path, classification, sizeBytes: 3,
      ageMs: ageMs < 0 ? null : ageMs, decision: { kind, reason } });
    expect(result.totals).toEqual({ observedBytes: 3, candidateBytes: kind === "candidate" ? 3 : 0,
      candidateFiles: kind === "candidate" ? 1 : 0, protectedFiles: kind === "candidate" ? 0 : 1 });
    // Preview preserves contents, timestamps, and directory membership.
    expect(await readFile(join(root, path), "utf8")).toBe("abc");
    expect((await lstat(join(root, path))).mtimeMs).toBe(nowMs - ageMs);
    expect(await readdir(dirname(join(root, path)))).toEqual([path.split("/").at(-1)!]);
  });
  test.each(["sensitive", "persistent"] as const)("protects %s even with expired retention", async classification => {
    const root = await fixture();
    await file(root, "cache/value", 2000);
    const result = await inventoryStorage({ roots: [{ id: "data", path: root }], nowMs,
      registry: createStorageProducerRegistry([{ ...base, classification }]) });
    expect(result.files[0]?.decision).toEqual({ kind: "protected", reason: "protected_classification" });
  });
  test("applies keep policies and explicit subtree exclusions", async () => {
    const root = await fixture();
    await file(root, "cache/keep", 2000);
    await file(root, "private/hidden", 2000);
    const result = await inventoryStorage({ roots: [{ id: "data", path: root }], nowMs,
      registry: createStorageProducerRegistry([{ ...base, retention: { kind: "keep", reason: "Pinned" } }]),
      exclusions: [{ rootId: "data", path: "private", reason: "Private material" }] });
    expect(result.files.map(row => row.path)).toEqual(["cache/keep"]);
    expect(result.files[0]?.decision).toEqual({ kind: "protected", reason: "keep_policy" });
    expect(result.issues).toContainEqual({ rootId: "data", path: "private", reason: "excluded", detail: "Private material" });
  });
  test("reports bounded partial results for entry and depth limits", async () => {
    const root = await fixture();
    await file(root, "one", 0);
    await file(root, "two", 0);
    const entries = await inventoryStorage({ roots: [{ id: "data", path: root }], registry, nowMs, limits: { maxEntries: 1 } });
    expect(entries).toMatchObject({ status: "partial", stopReason: "entry_limit", visitedEntries: 1 });
    expect(entries.files).toHaveLength(1);
    await file(root, "nested/deeper/hidden", 0);
    const depth = await inventoryStorage({ roots: [{ id: "data", path: root }], registry, nowMs, limits: { maxDepth: 1 } });
    expect(depth.status).toBe("partial");
    expect(depth.issues).toContainEqual({ rootId: "data", path: "nested", reason: "depth_limit" });
    expect(depth.files.some(row => row.path.includes("hidden"))).toBe(false);
  });
  test("honors cancellation before filesystem work", async () => {
    const controller = new AbortController();
    controller.abort();
    const result = await inventoryStorage({ roots: [{ id: "data", path: "missing" }], registry, signal: controller.signal });
    expect(result).toMatchObject({ status: "partial", stopReason: "cancelled", visitedEntries: 0, files: [], issues: [] });
  });
  test("reports time exhaustion using the monotonic budget", async () => {
    const clock = spyOn(performance, "now").mockReturnValueOnce(0).mockReturnValue(2000);
    try {
      const result = await inventoryStorage({ roots: [{ id: "data", path: "missing" }], registry });
      expect(result).toMatchObject({ status: "partial", stopReason: "time_limit", visitedEntries: 0, files: [] });
    } finally { clock.mockRestore(); }
  });
  test("rejects unsafe roots and overlapping roots without enumerating them", async () => {
    const root = await fixture();
    for (const path of ["relative", parse(root).root, "//server/share/data"]) {
      const result = await scan(path);
      expect(result.files).toEqual([]);
      expect(result.issues).toContainEqual({ rootId: "data", path: "", reason: "unsafe_root" });
    }
    const overlap = await inventoryStorage({ roots: [{ id: "data", path: root }, { id: "nested", path: join(root, "nested") }], registry });
    expect(overlap.issues.map(row => row.reason)).toEqual(["unsafe_root", "unsafe_root"]);
    expect(overlap.visitedEntries).toBe(0);
  });
  test("reports missing roots and refuses file roots", async () => {
    const root = await fixture();
    await file(root, "file", 0);
    expect((await scan(join(root, "absent"))).issues[0]?.reason).toBe("missing_root");
    expect((await scan(join(root, "file"))).issues[0]?.reason).toBe("unsafe_root");
  });
  test("does not traverse a directory link, a link root, or a linked ancestor", async () => {
    const root = await fixture();
    const outside = await fixture();
    await file(outside, "nested/private", 999_999_999);
    // Junctions work without Windows symlink developer privileges.
    await symlink(outside, join(root, "linked"), process.platform === "win32" ? "junction" : "dir");
    const result = await scan(root);
    expect(result.files).toEqual([]);
    expect(result.issues).toContainEqual({ rootId: "data", path: "linked", reason: "linked_path" });
    expect((await scan(join(root, "linked"))).issues[0]?.reason).toBe("linked_path");
    expect((await scan(join(root, "linked", "nested"))).issues[0]?.reason).toBe("linked_path");
    expect(await readFile(join(outside, "nested/private"), "utf8")).toBe("abc");
  });
  test.each(["transient", "persistent", "sensitive", "unknown"] as const)("excludes hard-linked %s metadata before any aggregation", async classification => {
    const root = await fixture();
    await file(root, "owned/value.dat", 999_999_999);
    await link(join(root, "owned/value.dat"), join(root, "alias"));
    const registered = createStorageProducerRegistry(classification === "unknown" ? [] : [{ ...base, classification, prefix: "owned" }]);
    const result = await inventoryStorage({ roots: [{ id: "data", path: root }], registry: registered, nowMs });
    expect(result.status).toBe("partial");
    expect(result.files).toEqual([]);
    expect(result.totals).toEqual({ observedBytes: 0, candidateBytes: 0, candidateFiles: 0, protectedFiles: 0 });
    expect(result.issues.every(issue => issue.reason === "linked_path")).toBe(true);
    expect(result.issues).toHaveLength(2);
  });
  test.each([
    { maxEntries: 0 }, { maxEntries: STORAGE_INVENTORY_LIMITS.maxEntries + 1 },
    { maxDepth: 0 }, { maxDurationMs: Number.NaN }, { maxDurationMs: 2001 },
  ])("rejects invalid limits %j", async limits => {
    await expect(inventoryStorage({ roots: [], registry, limits })).rejects.toThrow();
  });
  test("rejects invalid exclusion paths and duplicate root ids", async () => {
    const root = await fixture();
    await expect(inventoryStorage({ roots: [{ id: "data", path: root }], registry,
      exclusions: [{ rootId: "data", path: "../escape", reason: "unsafe" }] })).rejects.toThrow();
    await expect(inventoryStorage({ roots: [{ id: "data", path: root }, { id: "data", path: root }], registry })).rejects.toThrow();
  });
});
