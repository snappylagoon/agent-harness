import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { readSettingsStorageInventory, summarizeStorageInventory } from "@agent-harness/host/StorageInventorySettings";
import { STORAGE_INVENTORY_LIMITS } from "@agent-harness/host/StorageInventory";
import type { StorageInventoryResult } from "@agent-harness/host/StorageInventory";
import type { StorageProducer } from "@agent-harness/host/StorageProducers";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { force: true, recursive: true });
});
async function fixture(): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), "storage-settings-")));
  roots.push(root);
  return root;
}
function observation(): StorageInventoryResult {
  return { mode: "preview", generatedAtMs: 1000, status: "partial", stopReason: null,
    limits: STORAGE_INVENTORY_LIMITS, visitedEntries: 2,
    files: [{ rootId: "PRIVATE_ROOT", path: "PRIVATE_FILENAME", producerId: "PRIVATE_PRODUCER", classification: "persistent",
      sizeBytes: 3, modifiedAtMs: 0, ageMs: 1000,
      retention: { kind: "keep", reason: "PRIVATE_POLICY" }, decision: { kind: "protected", reason: "protected_classification" } }],
    issues: [{ rootId: "PRIVATE_ROOT", path: "PRIVATE_EXCLUSION", reason: "excluded", detail: "PRIVATE_EXPLANATION" }],
    totals: { observedBytes: 3, candidateBytes: 0, candidateFiles: 0, protectedFiles: 1 } };
}

describe("path-free Settings storage summaries", () => {
  test("aggregates category size, age, retention and protection without exposing row details", () => {
    const result = summarizeStorageInventory(observation());
    expect(result.categories).toHaveLength(6);
    expect(result.categories.find(item => item.classification === "persistent")).toMatchObject({
      files: 1, observedBytes: 3, candidateFiles: 0, protectedFiles: 1, oldestAgeMs: 1000, newestAgeMs: 1000,
      retention: { keepFiles: 1, ageBasedFiles: 0, expiredFiles: 0 },
      protectionReasons: [{ reason: "protected_classification", files: 1 }],
    });
    expect(result.issues).toEqual([{ reason: "excluded", count: 1 }]);
    expect(JSON.stringify(result)).not.toContain("PRIVATE_");
    expect(result.excludedAreas).toEqual(["session_data", "tenant_data", "unapproved_roots"]);
  });
  test("aggregates reason counts and preserves incomplete scan state", () => {
    const input = observation();
    const result = summarizeStorageInventory({ ...input, stopReason: "entry_limit",
      files: [...input.files, ...input.files], issues: [...input.issues, ...input.issues] });
    expect(result).toMatchObject({ status: "partial", stopReason: "entry_limit", issues: [{ reason: "excluded", count: 2 }] });
    expect(result.categories.find(item => item.classification === "persistent")?.protectionReasons).toEqual([
      { reason: "protected_classification", files: 2 },
    ]);
  });
  test("scans only the explicit model cache, excluding neighboring session and tenant material", async () => {
    const root = await fixture();
    await mkdir(join(root, "speech/models/revision"), { recursive: true });
    await writeFile(join(root, "speech/models/revision/weights.bin"), "abc");
    await mkdir(join(root, "tool-output/private-session"), { recursive: true });
    await writeFile(join(root, "tool-output/private-session/bash-private.txt"), "private tenant data");
    await writeFile(join(root, "private-database.sqlite"), "private tenant data");
    const result = await readSettingsStorageInventory(root);
    expect(result).toMatchObject({ status: "complete", totals: { observedBytes: 3, protectedFiles: 1, candidateFiles: 0 } });
    expect(JSON.stringify(result)).not.toContain("private");
    expect(JSON.stringify(result)).not.toContain("weights.bin");
  });
  test.each([undefined, ""])("does not discover roots when configuration is %s", async dataDir => {
    const result = await readSettingsStorageInventory(dataDir);
    expect(result).toMatchObject({ status: "partial", visitedEntries: 0, issues: [{ reason: "not_configured", count: 1 }] });
  });
  test("refuses a model-cache junction without scanning its target", async () => {
    const root = await fixture();
    const outside = await fixture();
    await writeFile(join(outside, "tenant-private.txt"), "private");
    await mkdir(join(root, "speech"));
    await symlink(outside, join(root, "speech/models"), process.platform === "win32" ? "junction" : "dir");
    const result = await readSettingsStorageInventory(root);
    expect(result).toMatchObject({ status: "partial", visitedEntries: 0, issues: [{ reason: "linked_path", count: 1 }] });
    expect(result.totals.observedBytes).toBe(0);
  });
});

test("reports sorted distinct configured age durations even with no observed files", () => {
  const day = 86_400_000;
  const result = summarizeStorageInventory({ ...observation(), files: [] }, true,
    [7 * day, day / 2, 7 * day, 0].map((maxAgeMs, index): StorageProducer => ({
      id: `cache_${index}`, label: "Derived cache", rootId: "data", prefix: `cache_${index}`,
      classification: "cache", retention: { kind: "age", maxAgeMs },
    })));
  expect(result.categories.find(category => category.classification === "cache")).toMatchObject({
    files: 0, retentionDays: [0, 0.5, 7], retention: { ageBasedFiles: 0, expiredFiles: 0 },
  });
});
test("includes applicable observed age policies without turning retained files into expiry candidates", () => {
  const input = observation();
  const result = summarizeStorageInventory({ ...input, files: [{ ...input.files[0]!, classification: "cache",
    retention: { kind: "age", maxAgeMs: 7 * 86_400_000 }, decision: { kind: "protected", reason: "within_retention" } }] });
  expect(result.categories.find(category => category.classification === "cache")).toMatchObject({
    retentionDays: [7], candidateFiles: 0, retention: { expiredFiles: 0 },
  });
});
test.each(["persistent", "sensitive", "unknown"] as const)("never implies age expiry for protected %s data", classification => {
  const input = observation();
  const result = summarizeStorageInventory({ ...input, files: [{ ...input.files[0]!, classification,
    retention: { kind: "age", maxAgeMs: 0 }, decision: { kind: "protected", reason: classification === "unknown" ? "unknown_producer" : "protected_classification" } }] });
  expect(result.categories.find(category => category.classification === classification)).toMatchObject({
    retentionDays: [], protectedFiles: 1, retention: { expiredFiles: 0 },
  });
});
test("keep-only manual policies expose no retention duration", () => {
  const input = observation();
  const result = summarizeStorageInventory({ ...input, files: [{ ...input.files[0]!, classification: "cache",
    retention: { kind: "keep", reason: "Manual owner cleanup" }, decision: { kind: "protected", reason: "keep_policy" } }] });
  expect(result.categories.find(category => category.classification === "cache")).toMatchObject({
    retentionDays: [], retention: { keepFiles: 1, ageBasedFiles: 0, expiredFiles: 0 },
  });
});
