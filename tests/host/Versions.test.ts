import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

import { METHODS, Scope } from "@agent-harness/protocol";

import { closeHistoryWorlds, openHistoryWorld, versionsOf, yamlOf } from "../agents/HistoryHost";
import type { HistoryWorld } from "../agents/HistoryHost";

// The version history of the agents on a real host (docs/AGENTS.md, "Version history"; docs/STORAGE.md): what a save, a delete and a restore record,
// and the `versions.*` methods over it.

afterEach(closeHistoryWorlds);

const KEY = "user:made";

/** An agent saved twice: v1 "Do it.", v2 "Changed.". */
async function twoVersions(options: { readonly versions?: false } = {}): Promise<HistoryWorld> {
  const world = await openHistoryWorld(options);
  await world.host.saveAgent({ yaml: yamlOf("made"), caller: { id: "ann" }, note: "first" });
  await world.host.saveAgent({ yaml: yamlOf("made", "Changed."), agentId: "made", caller: { id: "ann" } });
  return world;
}

const instructionsOf = (world: HistoryWorld): unknown => (world.host.getAgent("made").definition as { instructions?: string }).instructions;

describe("what a save records", () => {
  test("two different saves are v1 and v2, an identical save writes nothing, and agents.get and agents.list say the version", async () => {
    const world = await twoVersions();
    const same = await world.host.saveAgent({ yaml: yamlOf("made", "Changed."), agentId: "made" });
    expect(same).toMatchObject({ version: 2 });
    const versions = await world.host.listVersions({ kind: "agent", key: KEY });
    expect(versions.items.map((one) => [one.version, one.parentVersion, one.source, one.author, one.note])).toEqual([[2, 1, "api", "ann", null], [1, null, "api", "ann", "first"]]);
    expect(world.host.getAgent("made").version).toBe(2);
    // Only the saved agent has a version; every other listed agent (the built-in ones, however many) has none.
    const listed = world.host.listAgents().items;
    expect(listed.filter((one) => one.version !== null).map((one) => [one.id, one.version])).toEqual([["made", 2]]);
    expect(listed.some((one) => one.id === "researcher" && one.version === null)).toBe(true);
  });

  test("a save over the size cap still saves: version null and history skipped_too_large", async () => {
    const world = await openHistoryWorld();
    const saved = await world.host.saveAgent({ yaml: yamlOf("made", "x".repeat(300_000)) });
    expect(saved).toMatchObject({ version: null, history: "skipped_too_large" });
    expect(existsSync(world.file("made"))).toBe(true);
  });

  test("a save with the revision of an older read is version_conflict, and with the current one it is recorded", async () => {
    const world = await twoVersions();
    const read = world.host.getAgent("made").revision;
    writeFileSync(world.file("made"), yamlOf("made", "Hand edit."), "utf8");
    await expect(world.host.saveAgent({ yaml: yamlOf("made", "Mine."), agentId: "made", expectedRevision: read })).rejects.toMatchObject({ code: "version_conflict" });
    expect((await world.host.saveAgent({ yaml: yamlOf("made", "Mine."), agentId: "made" })).version).toBe(3);
  });

  test("a host with no store saves and deletes with version null, and versions.* is versions_not_configured", async () => {
    const world = await twoVersions({ versions: false });
    expect(world.host.getAgent("made").version).toBeNull();
    expect(await world.host.deleteAgent("made")).toEqual({ version: null });
    expect(existsSync(world.file("made"))).toBe(false);
    await expect(world.host.versionKeys({ kind: "agent" })).rejects.toMatchObject({ code: "versions_not_configured" });
  });
});

describe("versions.restore", () => {
  test("restoring v1 writes a new version 3 with restored_from 1 and puts the old text back", async () => {
    const world = await twoVersions();
    const out = await world.host.restoreVersion({ kind: "agent", key: KEY, version: "1", note: "back", caller: { id: "bob" } });
    expect(out).toMatchObject({ restoredFrom: 1, changed: true, version: { version: 3, restoredFrom: 1, source: "restore", author: "bob", note: "back", parentVersion: 2 } });
    expect(instructionsOf(world)).toBe("Do it.");
    expect(world.host.getAgent("made").version).toBe(3);
  });

  test("restoring the latest changes nothing", async () => {
    const world = await twoVersions();
    expect(await world.host.restoreVersion({ kind: "agent", key: KEY, version: "latest" })).toMatchObject({ restoredFrom: 2, changed: false, version: { version: 2 } });
    expect(await world.host.listVersions({ kind: "agent", key: KEY })).toMatchObject({ items: [{ version: 2 }, { version: 1 }] });
  });

  test("a stale expected_version is version_conflict and writes nothing", async () => {
    const world = await twoVersions();
    await expect(world.host.restoreVersion({ kind: "agent", key: KEY, version: "1", expectedVersion: 1 })).rejects.toMatchObject({ code: "version_conflict" });
    expect(instructionsOf(world)).toBe("Changed.");
  });

  test("a file that changed on disk since its latest version is version_conflict", async () => {
    const world = await twoVersions();
    writeFileSync(world.file("made"), yamlOf("made", "Hand edit."), "utf8");
    await expect(world.host.restoreVersion({ kind: "agent", key: KEY, version: "1" })).rejects.toMatchObject({ code: "version_conflict" });
    expect(readFileSync(world.file("made"), "utf8")).toContain("Hand edit.");
  });

  test("a read-only agent is agent_read_only", async () => {
    const world = await openHistoryWorld();
    const seam = world.host.kernel.root.get("versions");
    const definition = { version: 1, agent: "researcher", description: "d", instructions: "Old." };
    await seam!.record("agent", "user:researcher", { definition, yaml: "x", origin: "user" }, { source: "api" });
    await seam!.record("agent", "user:researcher", { definition: { ...definition, instructions: "Newer." }, yaml: "x", origin: "user" }, { source: "api" });
    await expect(world.host.restoreVersion({ kind: "agent", key: "user:researcher", version: "1" })).rejects.toMatchObject({ code: "agent_read_only" });
  });

  test("a deleted agent is restored from its last content", async () => {
    const world = await twoVersions();
    expect(await world.host.deleteAgent("made", { id: "ann" })).toEqual({ version: 3 });
    expect(world.host.listAgents().items.some((one) => one.id === "made")).toBe(false);
    const out = await world.host.restoreVersion({ kind: "agent", key: KEY, version: "2" });
    expect(out).toMatchObject({ changed: true, version: { version: 4, restoredFrom: 2 } });
    expect(instructionsOf(world)).toBe("Changed.");
  });

  test("a deleted agent whose name was taken since is agent_exists", async () => {
    const world = await twoVersions();
    await world.host.deleteAgent("made");
    writeFileSync(world.file("made"), yamlOf("made", "Again."), "utf8");
    await expect(world.host.restoreVersion({ kind: "agent", key: KEY, version: "1" })).rejects.toMatchObject({ code: "agent_exists" });
  });

  test("a version that no longer validates is refused with the agent's own code and writes nothing", async () => {
    const world = await openHistoryWorld();
    const invalid = { version: 1, agent: "made", description: "d", command: "rm" };
    await world.host.kernel.root.get("versions")!.record("agent", KEY, { definition: invalid, yaml: "x", origin: "user" }, { source: "api" });
    await world.host.saveAgent({ yaml: yamlOf("made") });
    await expect(world.host.restoreVersion({ kind: "agent", key: KEY, version: "1" })).rejects.toMatchObject({ code: "agent_invalid" });
    expect(instructionsOf(world)).toBe("Do it.");
    expect(await versionsOf(world.host, KEY)).toHaveLength(2);
  });
});

describe("what a delete records", () => {
  test("the tombstone is written before the file goes: a store that fails refuses the delete and the file stays", async () => {
    const world = await twoVersions();
    (world.host.kernel.root.get("versions") as unknown as { recordFull: () => Promise<never> }).recordFull = async () => {
      throw new Error("disk full");
    };
    await expect(world.host.deleteAgent("made")).rejects.toMatchObject({ code: "version_record_failed" });
    expect(existsSync(world.file("made"))).toBe(true);
    expect(world.host.listAgents().items.some((one) => one.id === "made")).toBe(true);
  });
});

describe("the versions.* reads", () => {
  test("keys, list with paging, get, diff and purge", async () => {
    const world = await twoVersions();
    const { host } = world;
    expect(await host.versionKeys({ kind: "agent" })).toMatchObject({ items: [{ key: KEY, latestVersion: 2, deleted: false }], nextCursor: null });
    const first = await host.listVersions({ kind: "agent", key: KEY, limit: 1 });
    expect(first).toMatchObject({ items: [{ version: 2 }], nextCursor: "2" });
    expect(await host.listVersions({ kind: "agent", key: KEY, limit: 1, cursor: first.nextCursor! })).toMatchObject({ items: [{ version: 1 }], nextCursor: null });
    expect((await host.getVersion({ kind: "agent", key: KEY, version: "latest" })).content).toMatchObject({ definition: { instructions: "Changed." }, origin: "user" });
    const diff = await host.diffVersions({ kind: "agent", key: KEY, from: "1" });
    expect(diff).toMatchObject({ from: 1, to: 2, identical: false });
    expect(diff.changes.map((change) => change.path)).toContain("/definition/instructions");
    await expect(host.purgeVersion({ kind: "agent", key: KEY, version: "2" })).rejects.toMatchObject({ code: "version_conflict" });
    expect(await host.purgeVersion({ kind: "agent", key: KEY, version: "1" })).toEqual({ purged: true });
    expect(await host.getVersion({ kind: "agent", key: KEY, version: "1" })).toMatchObject({ purged: true, content: null });
  });

  test.each([
    ["a version that is not there", (world: HistoryWorld) => world.host.getVersion({ kind: "agent", key: KEY, version: "9" }), "version_not_found"],
    ["a key that is not there", (world: HistoryWorld) => world.host.getVersion({ kind: "agent", key: "user:nobody", version: "latest" }), "version_not_found"],
    ["a purged version", async (world: HistoryWorld) => {
      await world.host.purgeVersion({ kind: "agent", key: KEY, version: "1" });
      return await world.host.restoreVersion({ kind: "agent", key: KEY, version: "1" });
    }, "version_not_found"],
    ["a kind nothing registered", (world: HistoryWorld) => world.host.restoreVersion({ kind: "mcp_server", key: "x", version: "1" }), "version_kind_unsupported"],
    ["text that is not a version", (world: HistoryWorld) => world.host.getVersion({ kind: "agent", key: KEY, version: "one" }), "invalid_input"],
  ])("%s is refused", async (_name, run, code) => {
    const world = await twoVersions();
    await expect(run(world)).rejects.toMatchObject({ code });
  });

  test("every versions.* method is a tenant admin's", () => {
    const scopes = Object.entries(METHODS as Record<string, { scope: string }>).filter(([name]) => name.startsWith("versions.")).map(([, def]) => def.scope);
    expect(scopes).toHaveLength(6);
    expect(new Set(scopes)).toEqual(new Set([Scope.ConfigAdmin]));
  });
});
