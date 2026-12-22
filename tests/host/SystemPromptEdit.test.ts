import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { EventType } from "@agent-harness/event-bus";
import { SYSTEM_PROMPT_APPEND_FILE, SYSTEM_PROMPT_FILE, createHost, readSystemPrompt } from "@agent-harness/host";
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
    expect(readdirSync(dir)).toEqual([SYSTEM_PROMPT_APPEND_FILE]);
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
