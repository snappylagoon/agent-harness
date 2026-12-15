import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";

// The skills a person owns (`skills.put`, their folder): origin and editable, a history of every write, the file hook and the restore.

const dirs: string[] = [];
const hosts: IHost[] = [];
afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.dispose()));
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // a file the OS still holds is a temp file: left for it
    }
  }
});

const md = (name: string, body: string): string => `---\nname: ${name}\ndescription: does ${name}\n---\n${body}\n`;

type Opened = { readonly host: IHost; readonly mine: string };

/** A host with a store and a user folder (`authored`, or a `skills-directory` row marked `user` when `viaDirectory`), an internal row and a bundle. */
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
/** Wait (bounded) until `condition` holds: a re-read of a folder is asynchronous. */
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
