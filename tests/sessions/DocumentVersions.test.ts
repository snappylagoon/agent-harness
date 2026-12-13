import { describe, expect, test } from "bun:test";

import {
  diffVersions,
  getVersion,
  listVersions,
  pruneVersions,
  purgeVersion,
  recordVersion,
  restoreVersion,
  type VersionKindHandlers,
  type VersionsEnv,
} from "@agent-harness/sessions/services/DocumentVersions";
import { fresh } from "../db/support";

type Applied = { key: string; content: unknown; ctx: { latestVersion: number | null; restoredFrom: number } };

/** A store-backed environment whose `agent` kind has a fake applier that remembers what it was asked to apply. */
function world(extra: Partial<VersionKindHandlers> = {}, retention?: VersionsEnv["retention"]) {
  const { uow, clock } = fresh();
  const applied: Applied[] = [];
  const handlers: VersionKindHandlers = {
    applier: { tombstones: false, apply: async (key, content, ctx) => void applied.push({ key, content, ctx }) },
    ...extra,
  };
  const env: VersionsEnv = { uow, clock, kinds: { get: (kind) => (kind === "agent" ? handlers : undefined) }, ...(retention === undefined ? {} : { retention }) };
  const save = (content: Record<string, unknown> | null, more: Partial<Parameters<typeof recordVersion>[1]> = {}) =>
    recordVersion(env, { kind: "agent", key: "user:a", content, source: "api", ...more });
  return { env, applied, save, clock };
}

const code = (promise: Promise<unknown>) => promise.then(() => "none", (error: { code?: string }) => error.code);

describe("recording", () => {
  test("a changed content is a new version, an unchanged one writes nothing", async () => {
    const w = world();
    expect((await w.save({ yaml: "a" })).version?.version).toBe(1);
    expect(await w.save({ yaml: "a" })).toMatchObject({ version: null, changed: false });
    const second = await w.save({ yaml: "b" });
    expect(second.version).toMatchObject({ version: 2, parentVersion: 1 });
  });

  test("a rename is linked through renamedFrom", async () => {
    const w = world();
    const made = await w.save({ yaml: "a" }, { key: "user:new", renamedFrom: "user:a" });
    expect(made.version).toMatchObject({ key: "user:new", version: 1, renamedFrom: "user:a" });
  });

  test("a text over 4 KiB is held as a blob and comes back whole", async () => {
    const w = world();
    const big = `line\n`.repeat(2000);
    await w.save({ yaml: big, name: "x" });
    const stored = await w.env.uow!.documentVersions.latest("agent", "user:a");
    expect(JSON.stringify(stored?.content)).not.toContain("line");
    expect((await getVersion(w.env, { kind: "agent", key: "user:a", version: "latest" })).content).toEqual({ yaml: big, name: "x" });
  });

  test("a literal secret is scrubbed and flags the row redacted", async () => {
    const w = world();
    const made = await w.save({ yaml: "api_key: sk-live-abcdefghijklmnopqrstuvwx1234" });
    expect(made.version?.redacted).toBe(true);
    expect(JSON.stringify((await getVersion(w.env, { kind: "agent", key: "user:a", version: 1 })).content)).not.toContain("abcdefghijklmnop");
  });

  test("content over the cap is skipped, not an error", async () => {
    const w = world();
    const huge = Array.from({ length: 5 }, (_, i) => `w${i} `.repeat(30_000));
    expect(await w.save({ parts: huge })).toEqual({ version: null, changed: false, history: "skipped_too_large" });
    expect(await listVersions(w.env, { kind: "agent", key: "user:a" })).toEqual([]);
  });
});

describe("restoring", () => {
  test("the applier re-applies the old content and the new version points back", async () => {
    const w = world();
    await w.save({ yaml: "a" });
    await w.save({ yaml: "b" });
    const out = await restoreVersion(w.env, { kind: "agent", key: "user:a", version: 1, expectedVersion: 2, note: "undo" });
    expect(w.applied).toHaveLength(1);
    expect(w.applied[0]).toMatchObject({ content: { yaml: "a" }, ctx: { latestVersion: 2, restoredFrom: 1 } });
    expect(out).toMatchObject({ changed: true, restoredFrom: 1, version: { version: 3, restoredFrom: 1, parentVersion: 2, source: "restore", note: "undo" } });
  });

  test("restoring the latest writes nothing", async () => {
    const w = world();
    await w.save({ yaml: "a" });
    expect(await restoreVersion(w.env, { kind: "agent", key: "user:a", version: 1 })).toMatchObject({ changed: false });
    expect(w.applied).toHaveLength(0);
  });

  const refused: [string, () => Promise<unknown>, string][] = [
    ["a stale expected version", async () => { const w = world(); await w.save({ yaml: "a" }); await w.save({ yaml: "b" }); return restoreVersion(w.env, { kind: "agent", key: "user:a", version: 1, expectedVersion: 1 }); }, "version_conflict"],
    ["a kind with no applier", async () => { const w = world(); return restoreVersion(w.env, { kind: "skill", key: "s", version: 1 }); }, "version_kind_unsupported"],
    ["a redacted version", async () => { const w = world(); await w.save({ yaml: "password: hunter2hunter2" }); await w.save({ yaml: "b" }); return restoreVersion(w.env, { kind: "agent", key: "user:a", version: 1 }); }, "version_kind_unsupported"],
    ["a tombstone the kind cannot apply", async () => { const w = world(); await w.save({ yaml: "a" }); await w.save(null); await w.save({ yaml: "c" }); return restoreVersion(w.env, { kind: "agent", key: "user:a", version: 2 }); }, "version_kind_unsupported"],
    ["a version that does not exist", async () => { const w = world(); await w.save({ yaml: "a" }); return restoreVersion(w.env, { kind: "agent", key: "user:a", version: 9 }); }, "version_not_found"],
    ["a purged version", async () => { const w = world(); await w.save({ yaml: "a" }); await w.save({ yaml: "b" }); await purgeVersion(w.env, { kind: "agent", key: "user:a", version: 1 }); return restoreVersion(w.env, { kind: "agent", key: "user:a", version: 1 }); }, "version_not_found"],
  ];
  test.each(refused)("%s is refused", async (_name, run, expected) => {
    expect(await code(run())).toBe(expected);
  });
});

describe("purge, prune and the rest", () => {
  test("purge refuses the latest and empties an older one", async () => {
    const w = world();
    await w.save({ yaml: "a" });
    await w.save({ yaml: "b" });
    expect(await code(purgeVersion(w.env, { kind: "agent", key: "user:a", version: 2 }))).toBe("version_conflict");
    expect(await purgeVersion(w.env, { kind: "agent", key: "user:a", version: 1 })).toEqual({ purged: true });
    expect(await getVersion(w.env, { kind: "agent", key: "user:a", version: 1 })).toMatchObject({ content: null, purged: true });
  });

  test("prune keeps the latest even when everything is old", async () => {
    const w = world({}, { keep: 1, maxAgeDays: 1 });
    await w.save({ yaml: "a" });
    await w.save({ yaml: "b" });
    await w.save({ yaml: "c" });
    w.clock.advance(5 * 86_400);
    await pruneVersions(w.env, { kind: "agent", key: "user:a" });
    expect((await listVersions(w.env, { kind: "agent", key: "user:a" })).map((v) => v.version)).toEqual([3]);
  });

  test("prune keeps a version a surviving restore refers to", async () => {
    const w = world({}, { keep: 1, maxAgeDays: 1 });
    await w.save({ yaml: "a" });
    await w.save({ yaml: "b" });
    await restoreVersion(w.env, { kind: "agent", key: "user:a", version: 1 });
    w.clock.advance(5 * 86_400);
    await pruneVersions(w.env, { kind: "agent", key: "user:a" });
    expect((await listVersions(w.env, { kind: "agent", key: "user:a" })).map((v) => v.version)).toEqual([3, 1]);
  });

  test("diff defaults to the latest against the one before; a prompt compares with builtin", async () => {
    const w = world();
    await w.save({ yaml: "a" });
    await w.save({ yaml: "b" });
    expect(await diffVersions(w.env, { kind: "agent", key: "user:a" })).toMatchObject({ from: 1, to: 2, identical: false });
    expect(await code(diffVersions(w.env, { kind: "agent", key: "user:a", from: "builtin" }))).toBe("version_not_found");
    await recordVersion(w.env, { kind: "prompt", key: "op_x", content: { fileText: "t" }, source: "api" });
    expect(await diffVersions(w.env, { kind: "prompt", key: "op_x" })).toMatchObject({ from: "builtin", to: 1 });
  });

  test("a host without a store answers versions_not_configured", async () => {
    const env: VersionsEnv = { uow: null, clock: { now: () => new Date() } };
    expect(await code(recordVersion(env, { kind: "agent", key: "k", content: {}, source: "api" }))).toBe("versions_not_configured");
    expect(await code(listVersions(env, { kind: "agent", key: "k" }))).toBe("versions_not_configured");
  });
});
