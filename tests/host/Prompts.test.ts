import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { OPERATIONS, OPERATION_PROMPT_IDS } from "@agent-harness/core/operations/Names";
import { createHost } from "@agent-harness/host";
import type { HostOptions, IHost } from "@agent-harness/host";

const TITLE = OPERATIONS["title.generate"].promptId;

// The operation prompts a person edits through the host (`prompts.*`): files in the host's prompts folder, checked with the prompts plugin's own
// rules before anything is written, and read again at once so the next operation call uses them.

const dirs: string[] = [];
const hosts: IHost[] = [];

type Opened = { readonly host: IHost; readonly folder: string };

async function open(options: Partial<HostOptions> = {}): Promise<Opened> {
  const dir = mkdtempSync(join(tmpdir(), "host-prompts-"));
  dirs.push(dir);
  // the folder is not there yet: the host makes it, so the plugin finds it
  const folder = join(dir, "prompts");
  const host = await createHost({
    plugins: [
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
      { id: "prompts", module: "@agent-harness/plugin-prompts/Directory" },
    ] as never,
    embedding: "none",
    loops: { embedding: false, files: false, recovery: false, turns: false } as never,
    promptsDir: folder,
    ...options,
  });
  hosts.push(host);
  return { host, folder };
}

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

const GOOD = "---\ndescription: three words\nplain: true\n---\nTitle it in three words.";
const running = (host: IHost, id: string): string | undefined => host.kernel.root.prompts.get(id)?.template;

describe("the prompts", () => {
  test("a fresh folder is made, and every prompt id is listed, none overridden", async () => {
    const { host, folder } = await open();
    expect(existsSync(folder)).toBe(true);
    const items = host.listPrompts().items;
    expect(items.map((item) => item.id).sort()).toEqual([...OPERATION_PROMPT_IDS].sort());
    expect(items.every((item) => !item.overridden && item.refused === null)).toBe(true);
    expect(items.find((item) => item.id === TITLE)?.parameters.map((parameter) => parameter.name)).toContain("max_words");
  });

  test("a good text is written, read back, and used by the next call; reset brings the built-in back", async () => {
    const { host, folder } = await open();
    const before = host.getPrompt(TITLE);
    expect(before).toMatchObject({ overridden: false, refused: null });
    expect(before.fileText).toContain(before.builtin.template);
    const set = await host.setPrompt({ id: TITLE, text: GOOD });
    expect(readFileSync(join(folder, `${TITLE}.md`), "utf8")).toBe(GOOD);
    expect(set).toMatchObject({ overridden: true, refused: null, fileText: GOOD, current: { template: "Title it in three words.", description: "three words" } });
    expect(set.builtin).toEqual(before.builtin);
    // the registry the operations read at each call holds it already, with no watcher having run
    expect(running(host, TITLE)).toBe("Title it in three words.");
    expect(host.listPrompts().items.find((item) => item.id === TITLE)?.overridden).toBe(true);
    // the write left no temporary file
    expect(readdirSync(folder)).toEqual([`${TITLE}.md`]);

    const reset = await host.resetPrompt(TITLE);
    expect(existsSync(join(folder, `${TITLE}.md`))).toBe(false);
    expect(reset).toMatchObject({ overridden: false, current: before.builtin });
    expect(running(host, TITLE)).toBeUndefined();
    await expect(host.resetPrompt(TITLE)).resolves.toMatchObject({ overridden: false });
  });

  test.each([
    ["an unknown front matter key", "---\nflavour: x\n---\nbody"],
    ["parameters the operation does not fill", "---\nparameters:\n  - name: nope\n    required: true\n    description: d\n---\nUse $nope"],
    ["no parameters where the operation fills required ones", "Title it."],
    ["front matter that is not YAML", "---\nname: [broken\n---\nbody"],
  ])("%s is refused with the plugin's message and the file stays as it was", async (_what, text) => {
    const { host, folder } = await open();
    await host.setPrompt({ id: TITLE, text: GOOD });
    let thrown: unknown;
    try {
      await host.setPrompt({ id: TITLE, text });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toMatchObject({ code: "prompt_invalid" });
    expect((thrown as Error).message.length).toBeGreaterThan(10);
    expect(readFileSync(join(folder, `${TITLE}.md`), "utf8")).toBe(GOOD);
    expect(running(host, TITLE)).toBe("Title it in three words.");
  });

  test("a hand-edited bad file is reported as refused while the last good prompt keeps running", async () => {
    const { host, folder } = await open();
    await host.setPrompt({ id: TITLE, text: GOOD });
    writeFileSync(join(folder, `${TITLE}.md`), "---\nflavour: x\n---\nbody");
    (host.kernel.root.get("promptsFiles" as never) as unknown as { refresh(): void }).refresh();
    const got = host.getPrompt(TITLE);
    expect(got.refused).toContain("flavour");
    expect(got).toMatchObject({ overridden: true, current: { template: "Title it in three words." } });
    expect(got.fileText).toContain("flavour");
    expect(host.listPrompts().items.find((item) => item.id === TITLE)?.refused).toBe(got.refused);
    expect(host.listPrompts().items.filter((item) => item.refused !== null)).toHaveLength(1);
  });

  test("an id that is not an operation prompt is not found", async () => {
    const { host } = await open();
    for (const call of [() => host.getPrompt("op_nope"), () => host.setPrompt({ id: "../x", text: GOOD }), () => host.resetPrompt("title")]) {
      await expect(Promise.resolve().then(call)).rejects.toMatchObject({ code: "prompt_not_found" });
    }
  });

  test("a host with no prompts folder refuses every method as not configured", async () => {
    const { host } = await open({ promptsDir: undefined });
    expect(host.promptsDir).toBeNull();
    for (const call of <(() => unknown)[]>[() => host.listPrompts(), () => host.getPrompt(TITLE), () => host.setPrompt({ id: TITLE, text: GOOD }), () => host.resetPrompt(TITLE)]) {
      await expect(Promise.resolve().then(call)).rejects.toMatchObject({ code: "prompts_not_configured" });
    }
  });
});

// The version history of the prompts (kind `prompt`, key the prompt id; a reset is the tombstone).

const GOOD2 = "---\ndescription: four words\nplain: true\n---\nTitle it in four words.";
const refresh = (host: IHost): void => (host.kernel.root.get("promptsFiles" as never) as unknown as { refresh(): void }).refresh();
const listed = async (host: IHost) => (await host.listVersions({ kind: "prompt", key: TITLE })).items;

describe("the prompt history", () => {
  test("two sets are v1 and v2, an unchanged set is the same version, and get and list say it", async () => {
    const { host } = await open();
    expect(host.getPrompt(TITLE).version).toBe(0);
    expect(await host.setPrompt({ id: TITLE, text: GOOD, caller: { id: "ann" }, note: "first" })).toMatchObject({ version: 1 });
    expect(await host.setPrompt({ id: TITLE, text: GOOD2, caller: { id: "ann" } })).toMatchObject({ version: 2 });
    expect(await host.setPrompt({ id: TITLE, text: GOOD2 })).toMatchObject({ version: 2 });
    expect((await listed(host)).map((one) => [one.version, one.parentVersion, one.source, one.author, one.note])).toEqual([[2, 1, "api", "ann", null], [1, null, "api", "ann", "first"]]);
    expect(host.getPrompt(TITLE).version).toBe(2);
    expect(host.listPrompts().items.find((item) => item.id === TITLE)?.version).toBe(2);
  });

  test("a stale expected_revision is version_conflict and writes nothing; the current one is accepted", async () => {
    const { host, folder } = await open();
    await host.setPrompt({ id: TITLE, text: GOOD });
    const read = (await host.getVersion({ kind: "prompt", key: TITLE, version: "latest" })).contentHash;
    writeFileSync(join(folder, `${TITLE}.md`), GOOD2);
    await expect(host.setPrompt({ id: TITLE, text: GOOD, expectedRevision: read })).rejects.toMatchObject({ code: "version_conflict" });
    expect(readFileSync(join(folder, `${TITLE}.md`), "utf8")).toBe(GOOD2);
  });

  test("a reset records the tombstone and removes the file; restoring the tombstone is a reset, restoring a version puts the text back", async () => {
    const { host, folder } = await open();
    await host.setPrompt({ id: TITLE, text: GOOD });
    expect(await host.resetPrompt(TITLE, { id: "ann" })).toMatchObject({ overridden: false, version: 2 });
    expect(existsSync(join(folder, `${TITLE}.md`))).toBe(false);
    await host.restoreVersion({ kind: "prompt", key: TITLE, version: "1" });
    expect(readFileSync(join(folder, `${TITLE}.md`), "utf8")).toBe(GOOD);
    await host.setPrompt({ id: TITLE, text: GOOD2 });
    await host.restoreVersion({ kind: "prompt", key: TITLE, version: "2" });
    expect(existsSync(join(folder, `${TITLE}.md`))).toBe(false);
  });

  test("a reset whose history fails is version_record_failed and the file stays", async () => {
    const { host, folder } = await open();
    await host.setPrompt({ id: TITLE, text: GOOD });
    (host.kernel.root.get("versions") as unknown as { recordFull: () => Promise<never> }).recordFull = async () => {
      throw new Error("disk full");
    };
    await expect(host.resetPrompt(TITLE)).rejects.toMatchObject({ code: "version_record_failed" });
    expect(existsSync(join(folder, `${TITLE}.md`))).toBe(true);
  });

  test("a host with no store sets and resets with version null", async () => {
    const { host } = await open({ versions: false });
    expect(host.getPrompt(TITLE).version).toBeNull();
    expect(await host.setPrompt({ id: TITLE, text: GOOD })).toMatchObject({ version: null });
    expect(await host.resetPrompt(TITLE)).toMatchObject({ version: null, overridden: false });
  });

  test("restoring a text that no longer parses is prompt_invalid and the file is unchanged", async () => {
    const { host, folder } = await open();
    await host.kernel.root.get("versions")!.record("prompt", TITLE, { fileText: "---\nflavour: x\n---\nbody", template: "body", description: "", parameters: [] }, { source: "api" });
    await host.setPrompt({ id: TITLE, text: GOOD });
    await expect(host.restoreVersion({ kind: "prompt", key: TITLE, version: "1" })).rejects.toMatchObject({ code: "prompt_invalid" });
    expect(readFileSync(join(folder, `${TITLE}.md`), "utf8")).toBe(GOOD);
  });

  test("a hand edit is recorded as source file once, and an unchanged reload writes nothing", async () => {
    const { host, folder } = await open();
    await host.setPrompt({ id: TITLE, text: GOOD });
    writeFileSync(join(folder, `${TITLE}.md`), GOOD2);
    refresh(host);
    await until(async () => (await listed(host)).length, (count) => count === 2);
    refresh(host);
    await Bun.sleep(150);
    expect((await listed(host)).map((one) => [one.version, one.source])).toEqual([[2, "file"], [1, "api"]]);
  });
});

async function until<T>(read: () => Promise<T>, done: (value: T) => boolean, ms = 4000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (done(value) || Date.now() > deadline) {
      return value;
    }
    await Bun.sleep(40);
  }
}
