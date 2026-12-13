import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { closeHistoryWorlds, openHistoryWorld, until, versionsOf, yamlOf } from "./HistoryHost";

// each test boots a host (kernel and a libSQL file): 9 s on a loaded machine against bun's 5 s; a ceiling for a hang, not an assertion
setDefaultTimeout(30_000);

// The agents directory hands what it reloads to the history (docs/AGENTS.md, "Version history"): a hand edit is a version with source `file`, an
// unchanged reload writes nothing, the text of the instructions file is part of the snapshot, and a slug rename moves the history to the new key.

afterEach(closeHistoryWorlds);

const KEY = "user:edited";

describe("the agents directory and the history", () => {
  test("a hand edit is a version with source file and no author; an unchanged reload writes nothing", async () => {
    const world = await openHistoryWorld();
    await world.host.saveAgent({ yaml: yamlOf("edited"), caller: { id: "ann" } });
    writeFileSync(world.file("edited"), yamlOf("edited", "Changed by hand."), "utf8");
    world.reload();
    const edited = await until(() => versionsOf(world.host, KEY), (versions) => versions.length === 2);
    expect(edited.map((one) => [one.version, one.source, one.author])).toEqual([[2, "file", null], [1, "api", "ann"]]);
    world.reload();
    await Bun.sleep(200);
    expect(await versionsOf(world.host, KEY)).toHaveLength(2);
    expect(world.host.getAgent("edited").version).toBe(2);
  });

  test("a file that no longer reads records nothing: the last good version keeps serving", async () => {
    const world = await openHistoryWorld();
    await world.host.saveAgent({ yaml: yamlOf("edited") });
    writeFileSync(world.file("edited"), "agent: [not, an, agent", "utf8");
    world.reload();
    await Bun.sleep(200);
    expect(await versionsOf(world.host, KEY)).toHaveLength(1);
  });

  test("the text of the instructions file is in the snapshot, and editing only that file is a new version with the same revision", async () => {
    const world = await openHistoryWorld();
    const instructions = join(world.agents, "edited.md");
    writeFileSync(instructions, "Be brief.", "utf8");
    const saved = await world.host.saveAgent({ yaml: "version: 1\nagent: edited\ndescription: Does a thing\ninstructionsFile: edited.md\n" });
    expect((await world.host.getVersion({ kind: "agent", key: KEY, version: "1" })).content).toMatchObject({ instructionsFileText: "Be brief." });
    writeFileSync(instructions, "Be thorough.", "utf8");
    world.reload();
    const versions = await until(() => versionsOf(world.host, KEY), (found) => found.length === 2);
    expect(versions.map((one) => one.source)).toEqual(["file", "api"]);
    expect((await world.host.getVersion({ kind: "agent", key: KEY, version: "latest" })).content).toMatchObject({ instructionsFileText: "Be thorough." });
    expect(world.host.getAgent("edited").revision).toBe(saved.agent.revision);
  });

  test("a slug rename writes a tombstone under the old key and version 1 under the new key, with renamed_from", async () => {
    const world = await openHistoryWorld();
    await world.host.saveAgent({ yaml: yamlOf("edited") });
    const renamed = await world.host.saveAgent({ yaml: yamlOf("moved"), agentId: "edited" });
    expect(renamed.version).toBe(1);
    expect((await versionsOf(world.host, "user:moved")).map((one) => [one.version, one.renamedFrom])).toEqual([[1, KEY]]);
    expect(await world.host.versionKeys({ kind: "agent", prefix: "user:" })).toMatchObject({ items: [{ key: KEY, deleted: true }, { key: "user:moved", deleted: false }] });
  });
});
