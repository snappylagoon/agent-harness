import { afterEach, expect, test } from "bun:test";
import { link, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { AiCallerSchema } from "@agent-harness/core";
import type { IHost } from "@agent-harness/host";
import { readHostStorageInventory } from "@agent-harness/host/StorageInventoryOwners";
import { TraceArchive } from "@agent-harness/plugin-trace";
import { LocalTraceStore } from "@agent-harness/sessions/Trace";

const roots: string[] = [];
const caller = AiCallerSchema.parse({ id: "ann" });
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { force: true, recursive: true }); });
async function fixture(): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), "inventory-owners-")));
  roots.push(root); return root;
}
async function file(root: string, relative: string, text = "abc"): Promise<void> {
  const path = join(root, relative); await mkdir(dirname(path), { recursive: true }); await writeFile(path, text);
}
function fakeHost(root: string) {
  let started = 0;
  const archive = Object.assign(Object.create(TraceArchive.prototype), { dir: root });
  const host = { kernel: { root: { get: () => archive } },
    seams: { trace: () => ({ store: new LocalTraceStore(root) }) },
    // A caller timeout cannot cancel this underlying operation. It must never start.
    withReadEnv: () => { started++; return new Promise<never>(() => undefined); },
  } as unknown as Pick<IHost, "kernel" | "seams" | "withReadEnv">;
  return { host, dbStarts: () => started };
}

test("shared identity roots fail closed without relying on any visible tenant page", async () => {
  const root = await fixture();
  // These names alias on a case-insensitive filesystem and can belong to distinct
  // database identities, including ones outside the caller's page or tenant.
  await file(root, "sessions/SESSION_A/turn/visible.jsonl");
  await file(root, "sessions/session_a/turn/private.jsonl", "foreign tenant data");
  await file(root, "provenance/TURN_A.jsonl");
  await file(root, "provenance/turn_a.jsonl", "foreign tenant data");
  await file(root, "snapshots/SESSION_A.git/objects/blob");
  const { host, dbStarts } = fakeHost(root);
  const result = await readHostStorageInventory(host, { snapshotsDir: join(root, "snapshots"), toolOutputDir: join(root, "output") }, caller);
  for (const id of ["session_jsonl", "provenance", "checkpoint_cache", "tool_output"]) {
    expect(result.sources?.find(source => source.id === id)).toMatchObject({ status: "unavailable", reason: "tenant_isolation", files: null, observedBytes: null });
  }
  expect(dbStarts()).toBe(0);
  expect(result).toMatchObject({ status: "partial", visitedEntries: 0, totals: { observedBytes: null, protectedFiles: 0, candidateFiles: 0 } });
  expect(result.categories.find(category => category.classification === "sensitive")?.observedBytes).toBeNull();
  expect(result.categories.find(category => category.classification === "transient")?.retentionDays).toEqual([7]);
  for (const secret of [root, "SESSION_A", "session_a", "TURN_A", "turn_a"]) expect(JSON.stringify(result)).not.toContain(secret);
}, 2000);

test("repeated concurrent inventory calls cannot accumulate unfinished database work", async () => {
  const root = await fixture();
  const { host, dbStarts } = fakeHost(root);
  const results = await Promise.all(Array.from({ length: 4 }, () => readHostStorageInventory(host, { snapshotsDir: root }, caller)));
  expect(dbStarts()).toBe(0);
  expect(results.every(result => result.visitedEntries === 0)).toBe(true);
}, 2000);

test("speech-cache hard links are omitted before sensitive metadata and totals reach Settings", async () => {
  const root = await fixture();
  const outside = await fixture();
  await file(outside, "foreign-private", "foreign tenant data");
  await mkdir(join(root, "speech/models/revision"), { recursive: true });
  await link(join(outside, "foreign-private"), join(root, "speech/models/revision/model.bin"));
  const { host } = fakeHost(root);
  const result = await readHostStorageInventory(host, { speech: { dataDir: root } }, caller);
  expect(result.sources?.find(source => source.id === "speech_models")).toMatchObject({ status: "partial", reason: "scan_incomplete", files: 0, observedBytes: null });
  expect(result.totals).toMatchObject({ observedBytes: null, candidateFiles: 0, protectedFiles: 0 });
  expect(result.issues).toContainEqual({ reason: "linked_path", count: 1 });
});

test("ordinary host-owned speech cache remains measurable with no database discovery", async () => {
  const root = await fixture();
  await file(root, "speech/models/revision/model.bin");
  const { host, dbStarts } = fakeHost(root);
  const result = await readHostStorageInventory(host, { speech: { dataDir: root } }, caller);
  expect(result.sources?.find(source => source.id === "speech_models")).toMatchObject({ status: "protected", files: 1, observedBytes: 3 });
  expect(dbStarts()).toBe(0);
});
