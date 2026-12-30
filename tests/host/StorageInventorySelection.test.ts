import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inventoryStorage } from "@agent-harness/host/StorageInventory";
import { createStorageProducerRegistry, protectedStorageProducer } from "@agent-harness/host/StorageProducers";

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { force: true, recursive: true }); });
async function fixture(): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), "inventory-selection-")));
  roots.push(root); return root;
}
const registry = createStorageProducerRegistry([protectedStorageProducer("session_jsonl")]);
test("enumerates selected session subtrees only and skips unselected links", async () => {
  const root = await fixture();
  const outside = await fixture();
  await mkdir(join(root, "sessions/visible"), { recursive: true });
  await mkdir(join(root, "sessions/foreign"));
  await writeFile(join(root, "sessions/visible/turn.jsonl"), "abc");
  await writeFile(join(root, "sessions/foreign/private.jsonl"), "foreign");
  await symlink(outside, join(root, "unselected-link"), process.platform === "win32" ? "junction" : "dir");
  const result = await inventoryStorage({ roots: [{ id: "session_jsonl", path: root }], registry,
    targets: [{ rootId: "session_jsonl", path: "sessions/visible" }] });
  expect(result.files.map(file => file.path)).toEqual(["sessions/visible/turn.jsonl"]);
  expect(result.issues).toEqual([]);
  expect(result.totals).toMatchObject({ observedBytes: 3, candidateFiles: 0 });
});
test("reads exact provenance file metadata without enumerating sibling files", async () => {
  const root = await fixture();
  await writeFile(join(root, "visible.jsonl"), "abc");
  await writeFile(join(root, "foreign.jsonl"), "foreign");
  const result = await inventoryStorage({ roots: [{ id: "session_jsonl", path: root }], registry,
    targets: [{ rootId: "session_jsonl", path: "visible.jsonl" }] });
  expect(result.visitedEntries).toBe(1);
  expect(result.files.map(file => file.path)).toEqual(["visible.jsonl"]);
});
test("an empty target selection performs no filesystem enumeration", async () => {
  const result = await inventoryStorage({ roots: [{ id: "session_jsonl", path: "untrusted-relative" }], registry, targets: [] });
  expect(result).toMatchObject({ status: "complete", visitedEntries: 0, files: [], issues: [] });
});
test.each(["../escape", "/absolute", "a/../escape"])("rejects unsafe target %s", async path => {
  await expect(inventoryStorage({ roots: [{ id: "session_jsonl", path: "unused" }], registry,
    targets: [{ rootId: "session_jsonl", path }] })).rejects.toThrow();
});
test("rejects duplicate or overlapping target selections", async () => {
  for (const path of ["selected", "selected/child"]) {
    await expect(inventoryStorage({ roots: [{ id: "session_jsonl", path: "unused" }], registry,
      targets: [{ rootId: "session_jsonl", path: "selected" }, { rootId: "session_jsonl", path }] })).rejects.toThrow();
  }
});
test("permits overlapping configured parents only when exact target regions are disjoint", async () => {
  const root = await fixture();
  await mkdir(join(root, "sessions/visible"), { recursive: true });
  await writeFile(join(root, "sessions/visible/trace.jsonl"), "abc");
  await mkdir(join(root, "provenance"));
  await writeFile(join(root, "provenance/visible.jsonl"), "abc");
  const result = await inventoryStorage({
    roots: [{ id: "session_jsonl", path: root }, { id: "provenance", path: join(root, "provenance") }],
    targets: [{ rootId: "session_jsonl", path: "sessions/visible" }, { rootId: "provenance", path: "visible.jsonl" }],
    registry: createStorageProducerRegistry([protectedStorageProducer("session_jsonl"), protectedStorageProducer("provenance")]),
  });
  expect(result.status).toBe("complete");
  expect(result.files).toHaveLength(2);
});
test("shares the entry budget across selected files and reports cancellation with no targets", async () => {
  const root = await fixture();
  await writeFile(join(root, "one.jsonl"), "abc");
  await writeFile(join(root, "two.jsonl"), "abc");
  const result = await inventoryStorage({ roots: [{ id: "session_jsonl", path: root }], registry,
    targets: [{ rootId: "session_jsonl", path: "one.jsonl" }, { rootId: "session_jsonl", path: "two.jsonl" }], limits: { maxEntries: 1 } });
  expect(result).toMatchObject({ status: "partial", stopReason: "entry_limit", visitedEntries: 1 });
  expect(result.files).toHaveLength(1);
  const controller = new AbortController(); controller.abort();
  expect(await inventoryStorage({ roots: [], targets: [], registry, signal: controller.signal })).toMatchObject({ status: "partial", stopReason: "cancelled" });
});
test("refuses overlapping target regions across different root ids", async () => {
  const root = await fixture();
  await mkdir(join(root, "selected"));
  const result = await inventoryStorage({
    roots: [{ id: "session_jsonl", path: root }, { id: "provenance", path: join(root, "selected") }],
    targets: [{ rootId: "session_jsonl", path: "selected" }, { rootId: "provenance", path: "" }],
    registry: createStorageProducerRegistry([protectedStorageProducer("session_jsonl"), protectedStorageProducer("provenance")]),
  });
  expect(result.files).toHaveLength(0);
  expect(result.issues.map(issue => issue.reason)).toEqual(["unsafe_root", "unsafe_root"]);
});
test.each(["VISIBLE", "VISIBLE/child", "visible/CHILD"])("refuses case-folded overlapping target %s", async path => {
  await expect(inventoryStorage({ roots: [{ id: "session_jsonl", path: "unused" }], registry,
    targets: [{ rootId: "session_jsonl", path: "visible" }, { rootId: "session_jsonl", path }] })).rejects.toThrow();
});
test("refuses case-only aliases of configured roots before enumeration", async () => {
  const root = await fixture();
  const result = await inventoryStorage({
    roots: [{ id: "session_jsonl", path: root }, { id: "provenance", path: root.toUpperCase() }],
    registry: createStorageProducerRegistry([protectedStorageProducer("session_jsonl"), protectedStorageProducer("provenance")]),
  });
  expect(result).toMatchObject({ status: "partial", visitedEntries: 0, files: [] });
  expect(result.issues.map(issue => issue.reason)).toEqual(["unsafe_root", "unsafe_root"]);
});
test("an exact target with noncanonical casing is never aggregated", async () => {
  const root = await fixture();
  await writeFile(join(root, "actual.jsonl"), "private metadata");
  const result = await inventoryStorage({ roots: [{ id: "session_jsonl", path: root }], registry,
    targets: [{ rootId: "session_jsonl", path: "ACTUAL.jsonl" }] });
  expect(result.status).toBe("partial");
  expect(result.files).toEqual([]);
  expect(result.totals.observedBytes).toBe(0);
});
