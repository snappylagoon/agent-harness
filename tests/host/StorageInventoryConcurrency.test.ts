import { expect, test } from "bun:test";
import type { Dir, Stats } from "node:fs";
import { join, resolve } from "node:path";

import { createStorageInventoryReader, STORAGE_INVENTORY_MAX_ACTIVE_SCANS } from "@agent-harness/host/StorageInventory";
import type { StorageInventoryFilesystem } from "@agent-harness/host/StorageInventory";
import { createStorageProducerRegistry } from "@agent-harness/host/StorageProducers";

const registry = createStorageProducerRegistry([]);
const firstRoot = resolve("inventory-reader-fixture-a");
const secondRoot = resolve("inventory-reader-fixture-b");
const firstPath = join(firstRoot, "first-private.txt");
const stalledPath = join(firstRoot, "stalled-private.txt");
const secondPath = join(secondRoot, "second.txt");
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function stat(file: boolean): Stats {
  return { isSymbolicLink: () => false, isDirectory: () => !file, isFile: () => file,
    size: file ? 3 : 0, mtimeMs: 1, nlink: 1 } as Stats;
}
function filesystem(): StorageInventoryFilesystem {
  const files = new Set([firstPath, stalledPath, secondPath]);
  return {
    lstat: (async (path: Parameters<StorageInventoryFilesystem["lstat"]>[0]) => stat(files.has(String(path)))) as StorageInventoryFilesystem["lstat"],
    realpath: (async (path: Parameters<StorageInventoryFilesystem["realpath"]>[0]) => String(path)) as StorageInventoryFilesystem["realpath"],
    opendir: async () => { throw new Error("Unexpected directory enumeration"); },
  };
}
const drained = () => new Promise<void>(resolve => setTimeout(resolve, 0));

test("deadline retains the scan slot through stalled I/O without sharing request data or mutating returned snapshots", async () => {
  const base = filesystem();
  const held = deferred<Stats>();
  let blockedCalls = 0;
  let stall = true;
  const read = createStorageInventoryReader({ ...base,
    lstat: (async (path: Parameters<StorageInventoryFilesystem["lstat"]>[0]) => {
      if (String(path) === stalledPath && stall) { blockedCalls++; return held.promise; }
      return base.lstat(path);
    }) as StorageInventoryFilesystem["lstat"],
  });
  const first = await read({ roots: [{ id: "first", path: firstRoot }], registry, nowMs: 1000,
    targets: [{ rootId: "first", path: "first-private.txt" }, { rootId: "first", path: "stalled-private.txt" }], limits: { maxDurationMs: 100 } });
  const original = JSON.stringify(first);
  expect(first).toMatchObject({ status: "partial", stopReason: "time_limit", generatedAtMs: 1000 });
  expect(first.files.map(file => file.path)).toEqual(["first-private.txt"]);
  expect(blockedCalls).toBe(STORAGE_INVENTORY_MAX_ACTIVE_SCANS);
  const repeated = await Promise.all(Array.from({ length: 4 }, () => read({ roots: [{ id: "second", path: secondRoot }], registry, nowMs: 2000 })));
  for (const result of repeated) {
    expect(result).toMatchObject({ status: "partial", generatedAtMs: 2000, visitedEntries: 0, files: [],
      issues: [{ rootId: "second", path: "", reason: "excluded", detail: "scan_capacity" }] });
    expect(JSON.stringify(result)).not.toContain("first-private");
  }
  expect(blockedCalls).toBe(1);
  stall = false;
  held.reject(new Error("Late private failure"));
  await drained();
  expect(JSON.stringify(first)).toBe(original);
  const fresh = await read({ roots: [{ id: "second", path: secondRoot }], registry,
    targets: [{ rootId: "second", path: "second.txt" }], nowMs: 3000 });
  expect(fresh.status).toBe("complete");
  expect(fresh.files.map(file => [file.rootId, file.path])).toEqual([["second", "second.txt"]]);
}, 2000);

test("cancellation retains capacity until late opendir and directory cleanup settle", async () => {
  const base = filesystem();
  const opening = deferred<Dir>();
  const started = deferred<void>();
  const closing = deferred<void>();
  const closeDone = deferred<void>();
  let opened = 0;
  let enumerated = 0;
  const read = createStorageInventoryReader({ ...base, opendir: async () => { opened++; started.resolve(undefined); return opening.promise; } });
  const controller = new AbortController();
  const pending = read({ roots: [{ id: "first", path: firstRoot }], registry, signal: controller.signal });
  await started.promise;
  controller.abort();
  const cancelled = await pending;
  expect(cancelled).toMatchObject({ status: "partial", stopReason: "cancelled", files: [] });
  opening.resolve({ close: async () => { closing.resolve(undefined); await closeDone.promise; },
    [Symbol.asyncIterator]: () => { enumerated++; throw new Error("A cancelled directory must not be read"); },
  } as unknown as Dir);
  await closing.promise;
  const busy = await read({ roots: [{ id: "second", path: secondRoot }], registry });
  expect(busy.issues).toContainEqual({ rootId: "second", path: "", reason: "excluded", detail: "scan_capacity" });
  expect(opened).toBe(1);
  expect(enumerated).toBe(0);
  closeDone.resolve(undefined);
  await drained();
  expect((await read({ roots: [{ id: "second", path: secondRoot }], registry,
    targets: [{ rootId: "second", path: "second.txt" }] })).status).toBe("complete");
}, 2000);

test("cancellation at final directory EOF cannot return a complete result", async () => {
  const controller = new AbortController();
  const read = createStorageInventoryReader({ ...filesystem(), opendir: async () => ({
    close: async () => undefined,
    [Symbol.asyncIterator]: () => ({ next: async () => { controller.abort(); return { done: true, value: undefined }; } }),
  } as unknown as Dir) });
  const result = await read({ roots: [{ id: "first", path: firstRoot }], registry, signal: controller.signal });
  expect(result).toMatchObject({ status: "partial", stopReason: "cancelled", files: [] });
}, 2000);
