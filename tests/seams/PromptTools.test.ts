import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { OPERATIONS } from "@agent-harness/core/operations/Names";
import { bootHarness, Service } from "@agent-harness/kernel";
import type { IKernel, IVersionRecordOptions } from "@agent-harness/kernel";
import { PROMPT_EDIT_TOOL, PROMPT_GET_TOOL } from "@agent-harness/plugin-prompts";

// `prompts-tools`: the agent reads an operation prompt (`prompt_get`) and sets or resets its override (`prompt_edit`), with the check the app's `prompts.set` uses.

const TITLE = OPERATIONS["title.generate"].promptId;
const GOOD = "---\ndescription: three words\nplain: true\n---\nTitle it in three words.";
const kernels: IKernel[] = [];
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(kernels.splice(0).map((kernel) => kernel.dispose()));
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

async function boot(): Promise<{ kernel: IKernel; folder: string }> {
  const folder = mkdtempSync(join(tmpdir(), "prompt-tools-"));
  dirs.push(folder);
  const kernel = await bootHarness({
    plugins: [
      { id: "prompts", module: "@agent-harness/plugin-prompts/Directory", options: { directory: folder } },
      { id: "tools", module: "@agent-harness/plugin-prompts/Tools" },
    ] as never,
  });
  kernels.push(kernel);
  return { kernel, folder };
}
const call = async (kernel: IKernel, tool: string, input: Record<string, unknown>, extras: Record<string, unknown> = {}): Promise<string> =>
  String(await kernel.root.tools.get(tool)!.handler(input, { extras } as never));

type Recorded = { readonly key: string; readonly content: Record<string, unknown> | null; readonly options: IVersionRecordOptions };

/** A `versions` seam that keeps what it is given, or throws when `failing`. */
class StubVersions extends Service {
  readonly recorded: Recorded[] = [];
  failing = false;
  constructor(kernel: IKernel) {
    super(kernel.root, "versions");
  }
  async record(_kind: string, key: string, content: Record<string, unknown> | null, options: IVersionRecordOptions): Promise<{ version: number; changed: boolean }> {
    if (this.failing) {
      throw new Error("disk full");
    }
    this.recorded.push({ key, content, options });
    return { version: this.recorded.length, changed: true };
  }
  register(): void {}
}

describe("prompt_get and prompt_edit", () => {
  test.each([
    [PROMPT_GET_TOOL, "read"],
    [PROMPT_EDIT_TOOL, "write"],
  ] as const)("%s is a %s tool, and a write is never unasked", async (tool, access) => {
    const entry = (await boot()).kernel.root.tools.get(tool)!;
    expect(entry.access).toBe(access);
    expect(entry.unasked).toBeUndefined();
  });

  test("get lists the ids, and returns one prompt with its file text", async () => {
    const { kernel } = await boot();
    expect(JSON.parse(await call(kernel, PROMPT_GET_TOOL, {})).ids).toContain(TITLE);
    const one = JSON.parse(await call(kernel, PROMPT_GET_TOOL, { id: TITLE }));
    expect(one).toMatchObject({ id: TITLE, overridden: false, refused: null });
    expect(one.fileText).toContain(one.builtin.template);
    await expect(call(kernel, PROMPT_GET_TOOL, { id: "op_nope" })).rejects.toThrow("not an operation prompt");
  });

  test("edit with a bad text is refused and writes nothing", async () => {
    const { kernel, folder } = await boot();
    await expect(call(kernel, PROMPT_EDIT_TOOL, { id: TITLE, text: "---\nunclosed" })).rejects.toThrow("nothing was written");
    expect(existsSync(join(folder, `${TITLE}.md`))).toBe(false);
  });

  test("edit writes, the next read shows it, and reset brings the built-in back", async () => {
    const { kernel, folder } = await boot();
    await call(kernel, PROMPT_EDIT_TOOL, { id: TITLE, text: GOOD });
    expect(readFileSync(join(folder, `${TITLE}.md`), "utf8")).toBe(GOOD);
    expect(JSON.parse(await call(kernel, PROMPT_GET_TOOL, { id: TITLE }))).toMatchObject({ overridden: true, current: { template: "Title it in three words." } });
    await call(kernel, PROMPT_EDIT_TOOL, { id: TITLE, reset: true });
    expect(existsSync(join(folder, `${TITLE}.md`))).toBe(false);
    expect(JSON.parse(await call(kernel, PROMPT_GET_TOOL, { id: TITLE })).overridden).toBe(false);
  });

  test("an edit records source tool with the session as author; a reset records the file, then the tombstone, before it removes", async () => {
    const { kernel, folder } = await boot();
    const seam = new StubVersions(kernel);
    await call(kernel, PROMPT_EDIT_TOOL, { id: TITLE, text: GOOD }, { conversationId: "s1" });
    expect(seam.recorded.map((one) => [one.key, one.options.source, one.options.author])).toEqual([[TITLE, "tool", "s1"]]);
    await call(kernel, PROMPT_EDIT_TOOL, { id: TITLE, reset: true }, { conversationId: "s1" });
    expect(seam.recorded.slice(1).map((one) => [one.content === null, one.options.source, one.options.author])).toEqual([[false, "system", null], [true, "tool", "s1"]]);
    expect(existsSync(join(folder, `${TITLE}.md`))).toBe(false);
  });

  test("a reset whose record throws is version_record_failed and the file stays", async () => {
    const { kernel, folder } = await boot();
    const seam = new StubVersions(kernel);
    await call(kernel, PROMPT_EDIT_TOOL, { id: TITLE, text: GOOD });
    seam.failing = true;
    await expect(call(kernel, PROMPT_EDIT_TOOL, { id: TITLE, reset: true })).rejects.toThrow("version_record_failed");
    expect(readFileSync(join(folder, `${TITLE}.md`), "utf8")).toBe(GOOD);
  });
});
