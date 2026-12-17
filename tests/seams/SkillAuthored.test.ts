import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Service, bootHarness } from "@agent-harness/kernel";
import type { IKernel, IVersionRecordOptions } from "@agent-harness/kernel";

// `skills-authored`: the skills the model writes (`skill_write`), live at once and back after a restart.

const kernels: IKernel[] = [];
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(kernels.splice(0).map((kernel) => kernel.dispose()));
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const folder = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "skills-authored-"));
  dirs.push(dir);
  return join(dir, "skills");
};
async function boot(directory: string): Promise<IKernel> {
  const kernel = await bootHarness({ plugins: [{ id: "authored", module: "@agent-harness/plugin-skills/Authored", options: { directory } }] as never });
  kernels.push(kernel);
  return kernel;
}
const create = async (kernel: IKernel, input: Record<string, unknown>): Promise<unknown> => await kernel.root.tools.get("skill_write")!.handler(input, {} as never);
/** A `versions` seam that keeps what it is given, or throws when `failing`. */
class StubVersions extends Service {
  readonly recorded: { readonly key: string; readonly content: Record<string, unknown> | null; readonly options: IVersionRecordOptions }[] = [];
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
const GOOD = { name: "release-notes", description: "Writes release notes: from the git log.", when_to_use: 'The person asks for "release notes".', body: "Run `git log`, group by type, one line per change." };

describe("skill_write", () => {
  test("is a write tool that is never unasked", async () => {
    const entry = (await boot(folder())).root.tools.get("skill_write")!;
    expect(entry.access).toBe("write");
    expect(entry.unasked).toBeUndefined();
  });

  test("disable_model_invocation writes the flag, and the skill is for the person only", async () => {
    const directory = folder();
    const kernel = await boot(directory);
    await create(kernel, { ...GOOD, name: "wait-what", disable_model_invocation: true });
    const text = readFileSync(join(directory, "wait-what", "SKILL.md"), "utf8");
    expect(text).toContain("disable-model-invocation: true");
    expect(text).not.toContain("user-invocable");
  });

  test("edit changes the named fields and keeps the rest, the other front matter and the files", async () => {
    const directory = folder();
    const kernel = await boot(directory);
    await create(kernel, { ...GOOD, op: "create" });
    const path = join(directory, "release-notes", "SKILL.md");
    writeFileSync(path, readFileSync(path, "utf8").replace("loading: on_demand", "loading: on_demand\nargument-hint: range"), "utf8");
    expect(String(await create(kernel, { op: "edit", name: "release-notes", description: "New text." }))).toContain("edited skill release-notes");
    const text = readFileSync(path, "utf8");
    expect(text).toContain("New text.");
    expect(text).toContain("argument-hint: range");
    expect(text).toContain(GOOD.body);
  });

  test("edit refuses a skill that is not the person's own", async () => {
    const kernel = await boot(folder());
    await expect(create(kernel, { op: "edit", name: "nope", description: "x" })).rejects.toThrow("only a skill you own");
  });

  test("writes the SKILL.md, registers the skill live, and it is back after a restart", async () => {
    const directory = folder();
    const kernel = await boot(directory);
    expect(String(await create(kernel, GOOD))).toContain("created skill release-notes");
    expect(readFileSync(join(directory, "release-notes", "SKILL.md"), "utf8")).toContain("loading: on_demand");
    expect(kernel.root.skills.get("release-notes")?.description).toBe(GOOD.description);
    expect(kernel.root.skills.get("release-notes")?.render()).toContain("group by type");
    await kernel.dispose();
    kernels.pop();
    expect((await boot(directory)).root.skills.has("release-notes")).toBe(true);
  });

  test("never replaces: a folder or another source holding the name refuses", async () => {
    const directory = folder();
    mkdirSync(join(directory, "taken"), { recursive: true });
    writeFileSync(join(directory, "taken", "SKILL.md"), "---\nname: taken\ndescription: x\n---\nbody\n");
    const kernel = await boot(directory);
    await expect(create(kernel, { ...GOOD, name: "taken" })).rejects.toThrow("exists");
    await create(kernel, GOOD);
    await expect(create(kernel, GOOD)).rejects.toThrow("exists");
  });

  test.each([
    ["a name off the grammar", { ...GOOD, name: "Release Notes" }, "not a skill name"],
    ["no body", { ...GOOD, body: "" }, "needs a description and a body"],
    ["an unknown loading", { ...GOOD, loading: "always" }, "loading is"],
  ])("refuses %s and writes nothing", async (_name, input, message) => {
    const directory = folder();
    const kernel = await boot(directory);
    await expect(create(kernel, input)).rejects.toThrow(message);
    expect(existsSync(join(directory, String(input.name)))).toBe(false);
  });
});

describe("skill_write history", () => {
  test("records the new skill as source tool, with the session as author", async () => {
    const kernel = await boot(folder());
    const seam = new StubVersions(kernel);
    await kernel.root.tools.get("skill_write")!.handler(GOOD, { extras: { conversationId: "sess-1" } } as never);
    expect(seam.recorded).toHaveLength(1);
    expect(seam.recorded[0]).toMatchObject({ key: "release-notes", options: { author: "sess-1", source: "tool" } });
    expect(String(seam.recorded[0]!.content?.["skillMd"])).toContain("group by type");
  });

  test("a history that fails does not fail the create", async () => {
    const kernel = await boot(folder());
    const seam = new StubVersions(kernel);
    seam.failing = true;
    expect(String(await create(kernel, GOOD))).toContain("created skill release-notes");
    expect(kernel.root.skills.has("release-notes")).toBe(true);
  });
});

describe("skill_read", () => {
  const read = async (kernel: IKernel, input: Record<string, unknown>): Promise<Record<string, unknown>> =>
    JSON.parse(String(await kernel.root.tools.get("skill_read")!.handler(input, {} as never))) as Record<string, unknown>;

  test("is a read tool", async () => {
    expect((await boot(folder())).root.tools.get("skill_read")!.access).toBe("read");
  });

  test("list gives name, description, when_to_use, loading and scope; get adds the body and the files", async () => {
    const kernel = await boot(folder());
    await create(kernel, { ...GOOD, files: { "scripts/run.ts": "console.log(1);" } });
    expect(await read(kernel, {})).toEqual({ items: [{ name: "release-notes", description: GOOD.description, when_to_use: GOOD.when_to_use, loading: "on_demand", scope: "user" }] });
    const got = await read(kernel, { op: "get", name: "release-notes" });
    expect(got).toMatchObject({ name: "release-notes", scope: "user", body: GOOD.body, files: { "scripts/run.ts": "console.log(1);" } });
  });

  test.each([
    ["an unknown skill", { op: "get", name: "nope" }],
    ["an unknown op", { op: "delete" }],
    ["a scope that is not one", { scope: "team" }],
    ["the project scope with no project", { scope: "project" }],
  ])("refuses %s", async (_name, input) => {
    await expect(read(await boot(folder()), input)).rejects.toThrow();
  });
});
