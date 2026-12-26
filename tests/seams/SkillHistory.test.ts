import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";


const dirs: string[] = [];
const hosts: IHost[] = [];
afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.dispose()));
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
    }
  }
});

const md = (name: string, body: string): string => `---\nname: ${name}\ndescription: does ${name}\n---\n${body}\n`;

type Opened = { readonly host: IHost; readonly mine: string };

async function open(viaDirectory = false): Promise<Opened> {
  const dir = mkdtempSync(join(tmpdir(), "skill-history-"));
  dirs.push(dir);
  const mine = join(dir, "skills");
  const bundle = join(dir, "bundle");
  mkdirSync(join(bundle, "helper"), { recursive: true });
  writeFileSync(join(bundle, "helper", "SKILL.md"), md("helper", "bundled"));
  mkdirSync(mine, { recursive: true });
  const host = await createHost({
    plugins: [
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
      viaDirectory
        ? { id: "mine", module: "@agent-harness/plugin-skills/Directory", options: { directory: mine, user: true } }
        : { id: "mine", module: "@agent-harness/plugin-skills/Authored", options: { directory: mine } },
      { id: "internal", module: "@agent-harness/plugin-skills/Internal" },
      { id: "bundle", module: "@agent-harness/plugin-skills/Directory", options: { directory: bundle, prefix: "acme:" } },
    ] as never,
    embedding: "none",
    loops: { embedding: false, files: false, recovery: false, turns: false } as never,
  });
  hosts.push(host);
  return { host, mine };
}

const versionsOf = async (host: IHost, key: string) => (await host.listVersions({ kind: "skill", key })).items;
async function until(condition: () => Promise<boolean>): Promise<void> {
  for (let tries = 0; tries < 60 && !(await condition()); tries += 1) {
    await Bun.sleep(50);
  }
}

describe("skills.put history", () => {
  test("two writes are versions 1 and 2, a write of the same content is the same version", async () => {
    const { host, mine } = await open();
    const first = await host.putSkill({ name: "notes", skillMd: md("notes", "one"), files: { "refs/a.txt": "a" }, caller: { id: "u1" } });
    const second = await host.putSkill({ name: "notes", skillMd: md("notes", "two"), files: { "refs/a.txt": "a" }, note: "second" });
    const same = await host.putSkill({ name: "notes", skillMd: md("notes", "two"), files: { "refs/a.txt": "a" } });
    expect([first.version, second.version, same.version]).toEqual([1, 2, 2]);
    expect(same.contentHash).toBe(second.contentHash);
    expect(first.contentHash).not.toBe(second.contentHash);
    expect(first.skill).toMatchObject({ name: "notes", origin: "user", editable: true });
    expect(readFileSync(join(mine, "notes", "refs", "a.txt"), "utf8")).toBe("a");
    expect((await host.getSkill("notes", { caller: { id: "u1" } as never })).body).toBe("two");
    const rows = await versionsOf(host, "notes");
    expect(rows.map((row) => [row.version, row.source])).toEqual([[2, "api"], [1, "api"]]);
    expect(rows.at(-1)?.author).toBe("u1");
  });

  test("files not named are removed, and a stale expected_revision is version_conflict with nothing written", async () => {
    const { host, mine } = await open();
    const first = await host.putSkill({ name: "notes", skillMd: md("notes", "one"), files: { "a.txt": "a" } });
    await host.putSkill({ name: "notes", skillMd: md("notes", "two"), files: {}, expectedRevision: first.contentHash });
    expect(existsSync(join(mine, "notes", "a.txt"))).toBe(false);
    await expect(host.putSkill({ name: "notes", skillMd: md("notes", "three"), files: {}, expectedRevision: first.contentHash })).rejects.toMatchObject({ code: "version_conflict" });
    expect(readFileSync(join(mine, "notes", "SKILL.md"), "utf8")).toBe(md("notes", "two"));
    expect(await versionsOf(host, "notes")).toHaveLength(2);
  });

  test.each([
    ["an internal skill", "agha-add-mcp", "internal skill"],
    ["a name off the rule", "Not A Name", "not a skill name"],
  ])("%s is refused", async (_what, name, message) => {
    const { host } = await open();
    await expect(host.putSkill({ name, skillMd: md(name, "x"), files: {} })).rejects.toMatchObject({ code: "invalid_input", message: expect.stringContaining(message) });
    expect(await versionsOf(host, name)).toHaveLength(0);
  });

  test("a SKILL.md that does not load is refused and the folder is as it was", async () => {
    const { host, mine } = await open();
    await host.putSkill({ name: "notes", skillMd: md("notes", "one"), files: {} });
    await expect(host.putSkill({ name: "notes", skillMd: md("other", "x"), files: {} })).rejects.toMatchObject({ code: "invalid_input" });
    expect(readFileSync(join(mine, "notes", "SKILL.md"), "utf8")).toBe(md("notes", "one"));
  });
});

describe("skills.list origin and editable", () => {
  test.each([
    ["a user skill", "notes", "user", true],
    ["a bundle's skill", "acme:helper", "bundle:acme", false],
    ["an internal skill", "agha-add-mcp", "internal", false],
  ])("%s", async (_what, name, origin, editable) => {
    const { host } = await open();
    await host.putSkill({ name: "notes", skillMd: md("notes", "one"), files: {} });
    expect((await host.listSkills({ caller: { id: "u1" } as never })).items.find((item) => item.name === name)).toMatchObject({ origin, editable });
    expect(await host.getSkill(name, { caller: { id: "u1" } as never })).toMatchObject({ origin, editable });
  });
});

describe("the file hook and the restore", () => {
  test("a hand edit is source file after the reload, and an unchanged reload writes nothing", async () => {
    const { host, mine } = await open(true);
    await host.putSkill({ name: "notes", skillMd: md("notes", "one"), files: {} });
    await until(async () => (await host.listSkills({ caller: { id: "u1" } as never })).items.some((item) => item.name === "notes"));
    writeFileSync(join(mine, "notes", "SKILL.md"), md("notes", "by hand"));
    host.kernel.root.skillsFiles.refresh();
    await until(async () => (await versionsOf(host, "notes")).length === 2);
    expect((await versionsOf(host, "notes")).map((row) => [row.version, row.source])).toEqual([[2, "file"], [1, "api"]]);
    host.kernel.root.skillsFiles.refresh();
    await Bun.sleep(300);
    expect(await versionsOf(host, "notes")).toHaveLength(2);
  });

  test("restoring version 1 appends a version that says so and rewrites the files", async () => {
    const { host, mine } = await open();
    await host.putSkill({ name: "notes", skillMd: md("notes", "one"), files: { "a.txt": "a" } });
    await host.putSkill({ name: "notes", skillMd: md("notes", "two"), files: {} });
    const restored = await host.restoreVersion({ kind: "skill", key: "notes", version: "1" });
    expect(restored).toMatchObject({ restoredFrom: 1, changed: true, version: { version: 3, source: "restore", restoredFrom: 1 } });
    expect(readFileSync(join(mine, "notes", "SKILL.md"), "utf8")).toBe(md("notes", "one"));
    expect(readFileSync(join(mine, "notes", "a.txt"), "utf8")).toBe("a");
    expect((await host.getSkill("notes", { caller: { id: "u1" } as never })).body).toBe("one");
  });

  test("a restore after the folder changed on disk is version_conflict", async () => {
    const { host, mine } = await open();
    await host.putSkill({ name: "notes", skillMd: md("notes", "one"), files: {} });
    await host.putSkill({ name: "notes", skillMd: md("notes", "two"), files: {} });
    writeFileSync(join(mine, "notes", "SKILL.md"), md("notes", "edited meanwhile"));
    await expect(host.restoreVersion({ kind: "skill", key: "notes", version: "1" })).rejects.toMatchObject({ code: "version_conflict" });
    expect(readFileSync(join(mine, "notes", "SKILL.md"), "utf8")).toBe(md("notes", "edited meanwhile"));
  });
});

describe("skills.put rename", () => {
  const caller = { id: "u1" } as never;

  test("moves the folder to the new name, keeps its supporting files and updates the live registry", async () => {
    const { host, mine } = await open();
    const first = await host.putSkill({ name: "notes", skillMd: md("notes", "one"), files: { "refs/a.txt": "a", "scripts/run.sh": "run" }, caller });
    const renamed = await host.putSkill({ name: "release-notes", previousName: "notes", skillMd: md("release-notes", "one"), files: {}, expectedRevision: first.contentHash, caller });
    expect(renamed.skill).toMatchObject({ name: "release-notes", origin: "user", editable: true, body: "one" });
    expect(renamed.contentHash).not.toBe(first.contentHash);
    expect(existsSync(join(mine, "notes"))).toBe(false);
    expect(readFileSync(join(mine, "release-notes", "SKILL.md"), "utf8")).toBe(md("release-notes", "one"));
    expect(readFileSync(join(mine, "release-notes", "refs", "a.txt"), "utf8")).toBe("a");
    expect(readFileSync(join(mine, "release-notes", "scripts", "run.sh"), "utf8")).toBe("run");
    expect((await host.listSkills({ caller })).items.filter((item) => item.editable).map((item) => item.name)).toEqual(["release-notes"]);
    await expect(host.getSkill("notes", { caller })).rejects.toMatchObject({ code: "skill_not_found" });
    expect((await host.getSkill("release-notes", { caller })).files).toEqual({ "refs/a.txt": "a", "scripts/run.sh": "run" });
    expect(host.kernel.root.skills.has("notes")).toBe(false);
  });

  test("files named in the rename are added or replaced, and the other supporting files stay", async () => {
    const { host, mine } = await open();
    await host.putSkill({ name: "notes", skillMd: md("notes", "one"), files: { "refs/a.txt": "a", "keep.txt": "keep" } });
    await host.putSkill({ name: "moved", previousName: "notes", skillMd: md("moved", "one"), files: { "refs/a.txt": "changed", "new.txt": "n" } });
    expect(readFileSync(join(mine, "moved", "refs", "a.txt"), "utf8")).toBe("changed");
    expect(readFileSync(join(mine, "moved", "keep.txt"), "utf8")).toBe("keep");
    expect(readFileSync(join(mine, "moved", "new.txt"), "utf8")).toBe("n");
  });

  test("moves the history: a tombstone under the old name and version 1 under the new name with renamed_from", async () => {
    const { host } = await open();
    await host.putSkill({ name: "notes", skillMd: md("notes", "one"), files: { "refs/a.txt": "a" }, caller });
    await host.putSkill({ name: "notes", skillMd: md("notes", "two"), files: { "refs/a.txt": "a" } });
    const renamed = await host.putSkill({ name: "moved", previousName: "notes", skillMd: md("moved", "two"), files: {}, caller });
    expect(renamed.version).toBe(1);
    expect((await versionsOf(host, "notes")).map((row) => [row.version, row.source, row.author])).toEqual([[3, "api", "u1"], [2, "api", null], [1, "api", "u1"]]);
    expect((await host.getVersion({ kind: "skill", key: "notes", version: "latest" })).content).toBeNull();
    expect((await versionsOf(host, "moved")).map((row) => [row.version, row.renamedFrom, row.source, row.author])).toEqual([[1, "notes", "api", "u1"]]);
    expect((await host.getVersion({ kind: "skill", key: "moved", version: "1" })).content).toMatchObject({ name: "moved", skillMd: md("moved", "two"), files: { "refs/a.txt": "a" } });
    expect((await host.getVersion({ kind: "skill", key: "notes", version: "1" })).content).toMatchObject({ skillMd: md("notes", "one"), files: { "refs/a.txt": "a" } });
    expect((await host.versionKeys({ kind: "skill", prefix: "notes" })).items.find((row) => row.key === "notes")).toMatchObject({ latestVersion: 3, deleted: true });
    expect((await host.versionKeys({ kind: "skill", prefix: "moved" })).items.find((row) => row.key === "moved")).toMatchObject({ latestVersion: 1, deleted: false });
  });

  test("previous_name equal to name is an ordinary write", async () => {
    const { host, mine } = await open();
    const first = await host.putSkill({ name: "notes", skillMd: md("notes", "one"), files: { "a.txt": "a" } });
    const second = await host.putSkill({ name: "notes", previousName: "notes", skillMd: md("notes", "two"), files: {}, expectedRevision: first.contentHash });
    expect(second.version).toBe(2);
    expect(existsSync(join(mine, "notes", "a.txt"))).toBe(false);
    expect((await versionsOf(host, "notes")).map((row) => row.version)).toEqual([2, 1]);
  });

  test("a stale expected_revision is version_conflict and nothing moves", async () => {
    const { host, mine } = await open();
    const first = await host.putSkill({ name: "notes", skillMd: md("notes", "one"), files: { "a.txt": "a" } });
    await host.putSkill({ name: "notes", skillMd: md("notes", "two"), files: { "a.txt": "a" } });
    await expect(host.putSkill({ name: "moved", previousName: "notes", skillMd: md("moved", "two"), files: {}, expectedRevision: first.contentHash })).rejects.toMatchObject({ code: "version_conflict" });
    expect(readFileSync(join(mine, "notes", "SKILL.md"), "utf8")).toBe(md("notes", "two"));
    expect(readFileSync(join(mine, "notes", "a.txt"), "utf8")).toBe("a");
    expect(existsSync(join(mine, "moved"))).toBe(false);
    expect(await versionsOf(host, "notes")).toHaveLength(2);
  });

  test("a taken new name is refused and both skills stay as they were", async () => {
    const { host, mine } = await open();
    await host.putSkill({ name: "notes", skillMd: md("notes", "one"), files: { "a.txt": "a" } });
    await host.putSkill({ name: "other", skillMd: md("other", "two"), files: { "b.txt": "b" } });
    await expect(host.putSkill({ name: "other", previousName: "notes", skillMd: md("other", "three"), files: {} })).rejects.toMatchObject({ code: "invalid_input", message: expect.stringContaining("already exists") });
    expect(readFileSync(join(mine, "notes", "SKILL.md"), "utf8")).toBe(md("notes", "one"));
    expect(readFileSync(join(mine, "notes", "a.txt"), "utf8")).toBe("a");
    expect(readFileSync(join(mine, "other", "SKILL.md"), "utf8")).toBe(md("other", "two"));
    await expect(host.putSkill({ name: "agha-add-mcp", previousName: "notes", skillMd: md("agha-add-mcp", "three"), files: {} })).rejects.toMatchObject({ code: "invalid_input", message: expect.stringContaining("already exists") });
    expect(readFileSync(join(mine, "notes", "SKILL.md"), "utf8")).toBe(md("notes", "one"));
    expect(await versionsOf(host, "notes")).toHaveLength(1);
  });

  test.each<[string, { name: string; previousName: string }, string, string]>([
    ["a missing old skill", { name: "moved", previousName: "nope" }, "skill_not_found", "no skill named 'nope'"],
    ["an internal old skill", { name: "moved", previousName: "agha-add-mcp" }, "invalid_input", "cannot be edited"],
    ["an old name off the rule", { name: "moved", previousName: "Not A Name" }, "invalid_input", "not a skill name"],
  ])("%s is refused", async (_what, names, code, message) => {
    const { host } = await open();
    await host.putSkill({ name: "notes", skillMd: md("notes", "one"), files: {} });
    await expect(host.putSkill({ ...names, skillMd: md(String(names.name), "x"), files: {} })).rejects.toMatchObject({ code, message: expect.stringContaining(message) });
    expect((await host.listSkills({ caller })).items.filter((item) => item.editable).map((item) => item.name)).toEqual(["notes"]);
  });

  test.each<[string, { skillMd: string; files: Record<string, string> }, string]>([
    ["front matter naming the old skill", { skillMd: md("notes", "one"), files: {} }, "front matter names"],
    ["a file outside the folder", { skillMd: md("moved", "one"), files: { "../escape.txt": "x" } }, "not a path inside"],
  ])("a failed rename (%s) restores the old folder, files and history", async (_what, change, message) => {
    const { host, mine } = await open();
    await host.putSkill({ name: "notes", skillMd: md("notes", "one"), files: { "a.txt": "a" } });
    await expect(host.putSkill({ name: "moved", previousName: "notes", skillMd: change.skillMd, files: { "new.txt": "n", "nested/deep/new.txt": "n", ...change.files } })).rejects.toMatchObject({ code: "invalid_input", message: expect.stringContaining(message) });
    expect(existsSync(join(mine, "notes", "SKILL.md"))).toBe(true);
    expect(existsSync(join(mine, "moved"))).toBe(false);
    expect(readFileSync(join(mine, "notes", "SKILL.md"), "utf8")).toBe(md("notes", "one"));
    expect(readFileSync(join(mine, "notes", "a.txt"), "utf8")).toBe("a");
    expect(existsSync(join(mine, "notes", "new.txt"))).toBe(false);
    expect(existsSync(join(mine, "notes", "nested"))).toBe(false);
    expect((await versionsOf(host, "notes")).map((row) => row.version)).toEqual([1]);
    expect(await host.listSkills({ caller })).toMatchObject({ items: expect.arrayContaining([expect.objectContaining({ name: "notes" })]) });
    expect(host.kernel.root.skills.has("moved")).toBe(false);
  });

  test("a skill read through skills-directory is re-registered under the new name", async () => {
    const { host, mine } = await open(true);
    await host.putSkill({ name: "notes", skillMd: md("notes", "one"), files: { "a.txt": "a" }, caller });
    await until(async () => (await host.listSkills({ caller })).items.some((item) => item.name === "notes"));
    const renamed = await host.putSkill({ name: "moved", previousName: "notes", skillMd: md("moved", "one"), files: {}, caller });
    expect(renamed.skill).toMatchObject({ name: "moved", origin: "user", editable: true });
    await until(async () => (await host.listSkills({ caller })).items.some((item) => item.name === "moved"));
    expect((await host.listSkills({ caller })).items.filter((item) => item.editable).map((item) => item.name)).toEqual(["moved"]);
    expect(readFileSync(join(mine, "moved", "a.txt"), "utf8")).toBe("a");
    await Bun.sleep(300);
    expect((await versionsOf(host, "moved")).map((row) => [row.version, row.source])).toEqual([[1, "api"]]);
  });
});
