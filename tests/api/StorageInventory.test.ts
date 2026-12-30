import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createClient, createLocalClient } from "@agent-harness/client-sdk";
import type { AiCaller } from "@agent-harness/core";
import { HARNESS_PREFIX } from "@agent-harness/protocol";
import { OwnerOnly } from "@agent-harness/sessions/Access";

import { ANN, call, cleanup, startServer, TOKENS } from "./Support";
import type { Running } from "./Support";

class InventoryAccess extends OwnerOnly {
  override canConfigureTypes(caller: AiCaller): boolean { return caller.id === ANN.id; }
}
let running: Running;
let root: string;
let summary: Awaited<ReturnType<Running["host"]["getStorageInventory"]>>;
const route = `${HARNESS_PREFIX}/config/storage_inventory`;
beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "storage-inventory-api-")));
  await mkdir(join(root, "speech/models/revision"), { recursive: true });
  await writeFile(join(root, "speech/models/revision/private-model.bin"), "abc");
  running = await startServer({ speech: { dataDir: root }, access: new InventoryAccess() });
  summary = await running.host.getStorageInventory({ caller: ANN });
});
afterAll(async () => { await cleanup(); if (root !== undefined) await rm(root, { recursive: true, force: true }); });

describe("Settings storage inventory API", () => {
  test("returns only bounded summaries and preserves model contents", async () => {
    const got = await call(running, "GET", route);
    expect(got.status).toBe(200);
    expect(got.json.data).toMatchObject({ mode: "preview", status: "partial",
      totals: { observed_bytes: null, protected_files: 1, candidate_files: 0 } });
    expect(got.json.data.categories).toHaveLength(6);
    expect(got.json.data.sources).toContainEqual(expect.objectContaining({ id: "speech_models", status: "protected", files: 1, observed_bytes: 3 }));
    expect(got.json.data.sources).toContainEqual(expect.objectContaining({ id: "session_jsonl", status: "unavailable", reason: "tenant_isolation", files: null, observed_bytes: null }));
    const serialized = JSON.stringify(got.json.data);
    expect(serialized).not.toContain(root);
    expect(serialized).not.toContain("private-model.bin");
    expect(await readFile(join(root, "speech/models/revision/private-model.bin"), "utf8")).toBe("abc");
  });
  test("round-trips zero, fractional and whole retention days through REST and the SDK", async () => {
    const fixture = { ...summary, categories: summary.categories.map(category => category.classification === "transient"
      ? { ...category, retentionDays: [0, 0.5, 7] } : category) };
    const supplied = spyOn(running.host, "getStorageInventory").mockResolvedValue(fixture);
    const client = createClient({ baseUrl: running.url, token: "agha_ann_secret" });
    try {
      const response = await call(running, "GET", route);
      expect(response.status).toBe(200);
      const category = response.json.data.categories.find((row: { classification: string }) => row.classification === "transient");
      expect(category.retention_days).toEqual([0, 0.5, 7]);
      expect(category.retentionDays).toBeUndefined();
      expect((await client.getStorageInventory()).categories.find(row => row.classification === "transient")?.retentionDays).toEqual([0, 0.5, 7]);
    } finally { supplied.mockRestore(); await client.close(); }
  });
  test("round-trips legacy omission without inventing default durations or source rows", async () => {
    const { sources, ...withoutSources } = summary;
    const legacy = { ...withoutSources, categories: summary.categories.map(({ retentionDays, ...category }) => category) };
    const supplied = spyOn(running.host, "getStorageInventory").mockResolvedValue(legacy);
    const client = createClient({ baseUrl: running.url, token: "agha_ann_secret" });
    try {
      const response = await call(running, "GET", route);
      expect(response.status).toBe(200);
      expect(response.json.data.sources).toBeUndefined();
      expect(response.json.data.categories.every((category: Record<string, unknown>) => !("retention_days" in category))).toBe(true);
      const received = await client.getStorageInventory();
      expect(received.sources).toBeUndefined();
      expect(received.categories.every(category => category.retentionDays === undefined)).toBe(true);
    } finally { supplied.mockRestore(); await client.close(); }
  });
  test.each([
    ["negative", [-1]], ["nonnumeric", ["PRIVATE_INVALID_DURATION"]],
  ] as const)("rejects %s retention output at the API boundary and returns a coded SDK error", async (_label, retentionDays) => {
    // Deliberately malformed host output exercises result validation, not request configuration.
    const invalid = { ...summary, categories: summary.categories.map(category => category.classification === "transient"
      ? { ...category, retentionDays: retentionDays as unknown as number[] } : category) };
    const supplied = spyOn(running.host, "getStorageInventory").mockResolvedValue(invalid);
    const client = createClient({ baseUrl: running.url, token: "agha_ann_secret" });
    try {
      const response = await call(running, "GET", route);
      expect(response.status).toBe(500);
      expect(response.json.error.code).toBe("internal_error");
      expect(JSON.stringify(response.json)).not.toContain("PRIVATE_INVALID_DURATION");
      await expect(client.getStorageInventory()).rejects.toMatchObject({ code: "internal_error", status: 500 });
    } finally { supplied.mockRestore(); await client.close(); }
  });
  test.each([
    [null, 401], ["agha_reader_secret", 403], ["agha_other_tenant_secret", 403], ["agha_bob_secret", 403],
  ] as const)("refuses unauthorized caller %s", async (token, status) => {
    expect((await call(running, "GET", route, { token })).status).toBe(status);
  });
  test.each(["path", "root", "tenant", "max_entries", "execute"])("rejects caller-supplied %s", async key => {
    expect((await call(running, "GET", `${route}?${key}=untrusted`)).status).toBe(400);
  });
  test("shares the authenticated dispatcher contract with the local typed client", async () => {
    const client = createLocalClient(async request => {
      const output = await running.server.dispatch({ method: request.method, params: request.params, signal: request.signal, caller: TOKENS["agha_ann_secret"]! });
      return output.ok ? output.data : { ok: false, error: output.error };
    });
    try {
      const result = await client.getStorageInventory();
      expect(result.totals.observedBytes).toBeNull();
      expect(result.sources?.find(source => source.id === "speech_models")?.observedBytes).toBe(3);
      expect(result.categories.find(row => row.classification === "persistent")?.retention.keepFiles).toBe(1);
    } finally { await client.close(); }
  });
});
