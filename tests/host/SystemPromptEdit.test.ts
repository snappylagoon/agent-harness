import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { EventType } from "@agent-harness/event-bus";
import { SYSTEM_PROMPT_HISTORY_LIMIT } from "@agent-harness/core";
import { SYSTEM_PROMPT_APPEND_FILE, SYSTEM_PROMPT_FILE, SYSTEM_PROMPT_HISTORY_FILE, createHost, readSystemPrompt } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";


const dirs: string[] = [];
const hosts: IHost[] = [];

type Opened = { readonly host: IHost; readonly dir: string; readonly shipped: string };

async function open(options: { readonly withFolder?: boolean } = {}): Promise<Opened> {
  const base = mkdtempSync(join(tmpdir(), "host-system-prompt-"));
  dirs.push(base);
  const dir = join(base, "prompt");
  const shipped = join(base, "shipped.md");
  writeFileSync(shipped, "Built-in text.\n");
  const host = await createHost({
    plugins: [{ id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${base.replaceAll("\\", "/")}/host.db` } }] as never,
    embedding: "none",
    loops: { embedding: false, files: false, recovery: false, turns: false } as never,
    systemPrompt: { file: shipped, ...(options.withFolder === false ? {} : { dir }) },
  });
  hosts.push(host);
  return { host, dir, shipped };
}

afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.dispose()));
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // a locked file on Windows is left to the OS
    }
  }
});

describe("system_prompt.get", () => {
  test("shows the built-in text as the effective text when no file is saved", async () => {
    const { host } = await open();
    expect(host.getSystemPrompt()).toMatchObject({ builtin: "Built-in text.", replacement: null, addition: null, effective: "Built-in text.", writable: true });
  });

  test.each([
    ["an addition", { addition: "Be brief." }, "Built-in text.\n\nBe brief."],
    ["a replacement", { replacement: "Mine." }, "Mine."],
    ["both", { replacement: "Mine.", addition: "Be brief." }, "Mine.\n\nBe brief."],
  ])("%s gives the text the model gets", async (_name, input, effective) => {
    const { host, dir } = await open();
    const view = await host.setSystemPrompt(input);
    expect(view.effective).toBe(effective);
    expect(readSystemPrompt({ file: join(dir, "..", "shipped.md"), dir })).toBe(effective);
  });

  test("with no folder it still reads, and says it is not writable", async () => {
    const { host } = await open({ withFolder: false });
    expect(host.getSystemPrompt()).toMatchObject({ effective: "Built-in text.", writable: false });
  });
});

describe("system_prompt.set", () => {
  test("a null or blank text removes that file and leaves the other", async () => {
    const { host, dir } = await open();
    await host.setSystemPrompt({ replacement: "Mine.", addition: "Be brief." });
    const view = await host.setSystemPrompt({ replacement: "   " });
    expect(existsSync(join(dir, SYSTEM_PROMPT_FILE))).toBe(false);
    expect(view).toMatchObject({ replacement: null, addition: "Be brief." });
    await host.setSystemPrompt({ addition: null });
    expect(existsSync(join(dir, SYSTEM_PROMPT_APPEND_FILE))).toBe(false);
  });

  test("creates the folder and leaves no temporary file", async () => {
    const { host, dir } = await open();
    await host.setSystemPrompt({ addition: "One." });
    expect(readdirSync(dir).sort()).toEqual([SYSTEM_PROMPT_APPEND_FILE, SYSTEM_PROMPT_HISTORY_FILE]);
    expect(readFileSync(join(dir, SYSTEM_PROMPT_APPEND_FILE), "utf8")).toBe("One.\n");
  });

  test("a text above 64 KiB is refused and nothing is written", async () => {
    const { host, dir } = await open();
    await expect(host.setSystemPrompt({ addition: "ok", replacement: "x".repeat(64 * 1024 + 1) })).rejects.toMatchObject({ code: "system_prompt_too_large" });
    expect(existsSync(dir)).toBe(false);
  });

  test("a stale revision is a version conflict", async () => {
    const { host } = await open();
    const read = host.getSystemPrompt().revision;
    await host.setSystemPrompt({ addition: "First." });
    await expect(host.setSystemPrompt({ addition: "Second.", expectedRevision: read })).rejects.toMatchObject({ code: "version_conflict" });
    await expect(host.setSystemPrompt({ addition: "Second.", expectedRevision: host.getSystemPrompt().revision })).resolves.toMatchObject({ addition: "Second." });
  });

  test("a folder named like a prompt file is refused, not replaced", async () => {
    const { host, dir } = await open();
    mkdirSync(join(dir, SYSTEM_PROMPT_FILE), { recursive: true });
    await expect(host.setSystemPrompt({ replacement: "Mine." })).rejects.toMatchObject({ code: "system_prompt_invalid" });
  });

  test("with no folder both writes say not configured", async () => {
    const { host } = await open({ withFolder: false });
    await expect(host.setSystemPrompt({ addition: "x" })).rejects.toMatchObject({ code: "system_prompt_not_configured" });
    await expect(host.resetSystemPrompt()).rejects.toMatchObject({ code: "system_prompt_not_configured" });
  });

  test("a change is published on the bus", async () => {
    const { host } = await open();
    const bus = await host.bus();
    const before = await bus.head();
    await host.setSystemPrompt({ addition: "x" });
    const events = await bus.read([EventType.SystemPromptChanged], before, 10);
    expect(events.events).toHaveLength(1);
  });
});

describe("system_prompt.reset", () => {
  test("removes the replacement, keeps the addition, and no file is no error", async () => {
    const { host, dir } = await open();
    await host.setSystemPrompt({ replacement: "Mine.", addition: "Be brief." });
    expect(await host.resetSystemPrompt()).toMatchObject({ replacement: null, addition: "Be brief.", effective: "Built-in text.\n\nBe brief." });
    expect(existsSync(join(dir, SYSTEM_PROMPT_FILE))).toBe(false);
    await expect(host.resetSystemPrompt()).resolves.toMatchObject({ replacement: null });
  });
});

describe("the history of versions", () => {
  test("no save yet means no version", async () => {
    const { host } = await open();
    expect(host.getSystemPrompt().versions).toEqual([]);
  });

  test("a save that changes a text adds a version with both texts, a number and the source", async () => {
    const { host } = await open();
    const view = await host.setSystemPrompt({ addition: "Be brief." });
    expect(view.versions).toEqual([{ version: 1, at: expect.any(String), source: "app", replacement: null, addition: "Be brief." }]);
    expect(Number.isNaN(Date.parse(view.versions[0]!.at))).toBe(false);
  });

  test("a save of the same content adds nothing", async () => {
    const { host } = await open();
    await host.setSystemPrompt({ addition: "Be brief." });
    const again = await host.setSystemPrompt({ addition: "Be brief.\n" });
    expect(again.versions.map((one) => one.version)).toEqual([1]);
    expect((await host.setSystemPrompt({})).versions).toHaveLength(1);
  });

  test("saving nothing with no file adds nothing", async () => {
    const { host } = await open();
    expect((await host.setSystemPrompt({ addition: "  " })).versions).toEqual([]);
  });

  test.each([
    ["resetting the replacement", async (host: IHost) => host.resetSystemPrompt(), { replacement: null, addition: "Be brief." }],
    ["clearing the addition", async (host: IHost) => host.setSystemPrompt({ addition: null }), { replacement: "Mine.", addition: null }],
  ])("%s adds a version", async (_name, change, texts) => {
    const { host } = await open();
    await host.setSystemPrompt({ replacement: "Mine.", addition: "Be brief." });
    const view = await change(host);
    expect(view.versions.map((one) => one.version)).toEqual([2, 1]);
    expect(view.versions[0]).toMatchObject(texts);
  });

  test("a restore is a save of an older version's two texts and adds a version", async () => {
    const { host } = await open();
    await host.setSystemPrompt({ replacement: "Mine.", addition: "Be brief." });
    await host.setSystemPrompt({ replacement: "Other.", addition: null });
    const first = host.getSystemPrompt().versions.at(-1)!;
    const view = await host.setSystemPrompt({ replacement: first.replacement, addition: first.addition });
    expect(view).toMatchObject({ replacement: "Mine.", addition: "Be brief." });
    expect(view.versions.map((one) => one.version)).toEqual([3, 2, 1]);
  });

  test("only the last 8 are kept, newest first, and numbers are never reused", async () => {
    const { host } = await open();
    let view = host.getSystemPrompt();
    for (let n = 1; n <= SYSTEM_PROMPT_HISTORY_LIMIT + 2; n += 1) view = await host.setSystemPrompt({ addition: `Rule ${n}.` });
    expect(SYSTEM_PROMPT_HISTORY_LIMIT).toBe(8);
    expect(view.versions.map((one) => one.version)).toEqual([10, 9, 8, 7, 6, 5, 4, 3]);
    expect(view.versions[0]!.addition).toBe("Rule 10.");
    expect((await host.setSystemPrompt({ addition: "Rule 11." })).versions[0]!.version).toBe(11);
  });

  test.each([
    ["not JSON", "{{"],
    ["not an object", "[1]"],
    ["versions of the wrong shape", JSON.stringify({ last: 3, versions: [{ version: "x" }] })],
  ])("a damaged history file (%s) counts as empty and the next save starts it again", async (_name, text) => {
    const { host, dir } = await open();
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, SYSTEM_PROMPT_HISTORY_FILE), text);
    expect(host.getSystemPrompt().versions).toEqual([]);
    expect((await host.setSystemPrompt({ addition: "One." })).versions.map((one) => one.version)).toEqual([1]);
  });

  test("the history is one file in the folder, written through a rename that leaves no temporary file", async () => {
    const { host, dir } = await open();
    await host.setSystemPrompt({ addition: "One." });
    await host.setSystemPrompt({ addition: "Two." });
    expect(readdirSync(dir).filter((name) => name.endsWith(".tmp"))).toEqual([]);
    expect(JSON.parse(readFileSync(join(dir, SYSTEM_PROMPT_HISTORY_FILE), "utf8")).versions).toHaveLength(2);
  });

  test("a folder named like the history file refuses the save and nothing is written", async () => {
    const { host, dir } = await open();
    mkdirSync(join(dir, SYSTEM_PROMPT_HISTORY_FILE), { recursive: true });
    await expect(host.setSystemPrompt({ addition: "One." })).rejects.toMatchObject({ code: "system_prompt_invalid" });
    expect(existsSync(join(dir, SYSTEM_PROMPT_APPEND_FILE))).toBe(false);
  });
});
