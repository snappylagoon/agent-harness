import { describe, expect, test } from "bun:test";

import { createClient, createLocalClient } from "@agent-harness/client-sdk";
import type { StorageInventorySummary } from "@agent-harness/client-sdk";
import { HARNESS_PREFIX, StorageInventorySummaryView } from "@agent-harness/protocol";

import { envelope, errorEnvelope, stubFetch } from "./Stubs";

const wire = {
  sources: [
    { id: "session_jsonl", classification: "sensitive", status: "protected", reason: "keep_policy", files: 1, observed_bytes: 3 },
    { id: "checkpoint_cache", classification: "sensitive", status: "partial", reason: "scan_incomplete", files: 0, observed_bytes: null },
  ],
  mode: "preview", generated_at_ms: 1000, status: "partial", stop_reason: "entry_limit",
  limits: { max_entries: 10_000, max_depth: 16, max_duration_ms: 2000 }, visited_entries: 10_000,
  categories: ["transient", "cache", "diagnostic", "persistent", "sensitive", "unknown"].map(classification => ({
    classification, retention_days: classification === "transient" ? [0, 0.5, 7] : [], files: 0, observed_bytes: 0, candidate_bytes: 0, candidate_files: 0, protected_files: 0,
    oldest_age_ms: null, newest_age_ms: null, retention: { keep_files: 0, age_based_files: 0, expired_files: 0 }, protection_reasons: [],
  })),
  issues: [{ reason: "depth_limit", count: 1 }], excluded_areas: ["session_data", "tenant_data", "unapproved_roots"],
  totals: { observed_bytes: 0, candidate_bytes: 0, candidate_files: 0, protected_files: 0 },
};

describe("typed storage inventory clients", () => {
  test("local convenience method uses empty params, forwards cancellation and shares the generated operation", async () => {
    const calls: { method: string; params: Record<string, unknown>; signal?: AbortSignal }[] = [];
    const client = createLocalClient(async request => { calls.push(request); return wire; });
    const controller = new AbortController();
    try {
      const summary: StorageInventorySummary = await client.getStorageInventory({ signal: controller.signal });
      expect(summary).toMatchObject({ generatedAtMs: 1000, status: "partial", stopReason: "entry_limit",
        limits: { maxEntries: 10_000 }, issues: [{ reason: "depth_limit", count: 1 }],
        excludedAreas: ["session_data", "tenant_data", "unapproved_roots"] });
      expect(await client.config.storageInventory()).toEqual(summary);
      expect(calls.map(call => [call.method, call.params])).toEqual([
        ["config.storage_inventory", {}], ["config.storage_inventory", {}],
      ]);
      expect(calls[0]?.signal).toBe(controller.signal);
      expect(summary.categories[0]?.retentionDays).toEqual([0, 0.5, 7]);
      expect(summary.sources?.[0]).toMatchObject({ id: "session_jsonl", observedBytes: 3, status: "protected" });
      expect(summary.sources?.find(source => source.id === "checkpoint_cache")).toMatchObject({ status: "partial", reason: "scan_incomplete", files: 0, observedBytes: null });
    } finally { await client.close(); }
  });
  test("REST convenience method uses the Settings GET route and decodes category fields", async () => {
    const stub = stubFetch(() => envelope(wire));
    const client = createClient({ baseUrl: "http://host.test", token: "fixture", fetch: stub.fetch });
    try {
      const summary = await client.getStorageInventory();
      expect(stub.seen[0]?.url.pathname).toBe(`${HARNESS_PREFIX}/config/storage_inventory`);
      expect(stub.seen[0]?.method).toBe("GET");
      expect(stub.seen[0]?.url.search).toBe("");
      expect(summary.categories[0]?.retentionDays).toEqual([0, 0.5, 7]);
      expect(summary.categories[0]?.retention).toEqual({ keepFiles: 0, ageBasedFiles: 0, expiredFiles: 0 });
    } finally { await client.close(); }
  });
  test.each(["rest", "local"] as const)("%s preserves omitted legacy durations and sources", async kind => {
    const { sources, ...withoutSources } = wire;
    const legacy = { ...withoutSources, categories: wire.categories.map(({ retention_days, ...category }) => category) };
    const client = kind === "rest"
      ? createClient({ baseUrl: "http://host.test", token: "fixture", fetch: stubFetch(() => envelope(legacy)).fetch })
      : createLocalClient(async () => legacy);
    try {
      const received = await client.getStorageInventory();
      expect(received.sources).toBeUndefined();
      expect(received.categories.every(category => category.retentionDays === undefined)).toBe(true);
    } finally { await client.close(); }
  });
  test.each([
    ["null", null], ["scalar", 7], ["negative", [-1]], ["string", ["7"]],
    ["null member", [null]], ["NaN", [Number.NaN]], ["infinity", [Number.POSITIVE_INFINITY]],
    ["too many policies", Array.from({ length: 129 }, () => 7)],
    ["out of range", [Number.MAX_SAFE_INTEGER]],
  ])("rejects invalid %s retention_days on the wire", (_label, retention_days) => {
    expect(StorageInventorySummaryView.safeParse({ ...wire,
      categories: wire.categories.map((category, index) => index === 0 ? { ...category, retention_days } : category),
    }).success).toBe(false);
  });
  test("keeps authorization failures coded and rejects unknown request fields", async () => {
    const stub = stubFetch(() => errorEnvelope(403, "forbidden_scope"));
    const client = createClient({ baseUrl: "http://host.test", token: "fixture", fetch: stub.fetch });
    try {
      await expect(client.getStorageInventory()).rejects.toMatchObject({ code: "forbidden_scope" });
      await expect(client.config.storageInventory({ path: "untrusted" } as never)).rejects.toMatchObject({ code: "invalid_params" });
      expect(stub.seen).toHaveLength(1);
    } finally { await client.close(); }
  });
  test("the wire schema rejects filenames and free-form issue detail", () => {
    expect(StorageInventorySummaryView.safeParse(wire).success).toBe(true);
    const { sources, ...legacy } = wire;
    expect(StorageInventorySummaryView.safeParse({ ...legacy, categories: legacy.categories.map(({ retention_days, ...category }) => category) }).success).toBe(true);
    expect(StorageInventorySummaryView.safeParse({ ...wire, sources: [{ ...sources[0], path: "private" }] }).success).toBe(false);
    expect(StorageInventorySummaryView.safeParse({ ...wire, files: [{ path: "private" }] }).success).toBe(false);
    expect(StorageInventorySummaryView.safeParse({ ...wire, issues: [{ reason: "unreadable", count: 1, detail: "private" }] }).success).toBe(false);
  });
});
