import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { UserPromptOrigin, bootHarness } from "@agent-harness/kernel";
import type { IKernel } from "@agent-harness/kernel";
import { SHIPPED_USER_PROMPTS, UserPromptRefused, parseUserPromptFile } from "@agent-harness/plugin-prompts";
import type { IUserPromptRefusal } from "@agent-harness/plugin-prompts";


const dirs: string[] = [];
const kernels: IKernel[] = [];

afterEach(async () => {
  await Promise.all(kernels.splice(0).map((kernel) => kernel.dispose()));
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const folder = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "user-prompts-"));
  dirs.push(dir);
  return dir;
};
const write = (dir: string, name: string, text: string): void => {
  mkdirSync(join(dir, ...name.split("/").slice(0, -1)), { recursive: true });
  writeFileSync(join(dir, name), text);
};
const REVIEW = "---\ndescription: Review it\narguments:\n  - name: focus\n    description: where\n---\nReview $focus";

async function boot(options: Record<string, unknown>, watch = false): Promise<{ kernel: IKernel; refusals: IUserPromptRefusal[]; names: () => string[] }> {
  const kernel = await bootHarness({ plugins: [{ id: "prompts", module: "@agent-harness/plugin-prompts/UserDirectory", options }] as never });
  kernels.push(kernel);
  const refusals: IUserPromptRefusal[] = [];
  kernel.root.on("user-prompts/refused", (refusal) => void refusals.push(refusal));
  if (watch) {
    kernel.watch();
  }
  return { kernel, refusals, names: () => kernel.root.userPrompts.list().map((row) => row.entry.name ?? row.id).sort() };
}

async function until(check: () => boolean, what: string, ms = 6000): Promise<void> {
  const stop = Date.now() + ms;
  while (Date.now() < stop) {
    if (check()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  throw new Error(`STALE: ${what}`);
}

describe("reading a user prompts folder", () => {
  test("a file is a user prompt named by its file, a subfolder is a namespace, the prefix is applied, README is not a prompt", async () => {
    const dir = folder();
    write(dir, "review.md", REVIEW);
    write(dir, "git/status.md", "Say what changed");
    write(dir, "README.md", "not a prompt");
    const { names, kernel } = await boot({ directory: dir, prefix: "x-" });
    expect(names()).toEqual(["x-git:status", "x-review"]);
    expect(kernel.root.commands.list()).toEqual([]);
    const review = kernel.root.userPrompts.list().find((row) => row.entry.name === "x-review")!;
    expect(review.entry).toMatchObject({
      origin: UserPromptOrigin.User,
      description: "Review it",
      template: "Review $focus",
      arguments: [{ name: "focus", description: "where", required: false, type: "string" }],
    });
  });

  test("shipped user prompt examples match config/user-prompts/*.md verbatim", () => {
    const root = resolve(import.meta.dir, "..", "..", "config", "user-prompts");
    for (const [name, embedded] of Object.entries(SHIPPED_USER_PROMPTS)) {
      const disk = readFileSync(join(root, `${name}.md`), "utf8").replace(/\r\n/g, "\n");
      expect(embedded.replace(/\r\n/g, "\n")).toBe(disk);
    }
  });

  test("migrates existing user markdown files from a legacy commands folder without overwriting newer prompt files", async () => {
    const legacy = folder();
    const target = folder();
    write(legacy, "custom.md", "Legacy custom");
    write(legacy, "review.md", "Legacy review");
    write(target, "review.md", "Target review");
    const { names, kernel } = await boot({ directory: target, migrateFrom: legacy });
    expect(names()).toEqual(["custom", "review"]);
    expect(kernel.root.userPrompts.list().find((row) => row.entry.name === "review")!.entry.template).toBe("Target review");
  });

  test.each([
    ["front matter that is not YAML", "---\nname: [unclosed\n---\nbody"],
    ["a name that is no prompt name", "---\nname: Bad Name\n---\nbody"],
    ["an enum argument without choices", "---\narguments:\n  - { name: a, type: enum }\n---\nbody"],
    ["no text after the front matter", "---\ndescription: empty\n---\n"],
    ["a flag that is not a boolean", "---\noverride: yes please\n---\nbody"],
  ])("a file with %s is a UserPromptRefused naming the file", (_what, text) => {
    expect(() => parseUserPromptFile(text, "/x/a.md", [], "a", UserPromptOrigin.User)).toThrow(UserPromptRefused);
    expect(() => parseUserPromptFile(text, "/x/a.md", [], "a", UserPromptOrigin.User)).toThrow("/x/a.md");
  });

  test("a folder that is not there has no prompts and is no error; create makes it", async () => {
    const dir = join(folder(), "later");
    expect((await boot({ directory: dir })).names()).toEqual([]);
    expect(existsSync(dir)).toBe(false);
    await boot({ directory: dir, create: true });
    expect(existsSync(dir)).toBe(true);
  });
});

describe("while the kernel watches", () => {
  test("an added, an edited and a removed file are followed; a refused file keeps the last good version and is named", async () => {
    const dir = folder();
    write(dir, "review.md", REVIEW);
    const { kernel, names, refusals } = await boot({ directory: dir }, true);
    const text = () => kernel.root.userPrompts.get(kernel.root.userPrompts.ids()[0]!)?.template;
    expect(text()).toBe("Review $focus");

    write(dir, "other.md", "Other");
    await until(() => names().includes("other"), "the added file is registered");

    write(dir, "review.md", `${REVIEW} again`);
    await until(() => kernel.root.userPrompts.list().some((row) => row.entry.template === "Review $focus again"), "the edit is followed");

    write(dir, "review.md", "---\nname: [broken\n---\nbody");
    await until(() => refusals.length > 0, "the bad file is refused");
    expect(refusals[0]!.message).toContain("review.md");
    expect(kernel.root.userPrompts.list().some((row) => row.entry.template === "Review $focus again")).toBe(true);

    rmSync(join(dir, "other.md"));
    await until(() => !names().includes("other"), "the removed file is gone");
    expect(names()).toEqual(["review"]);
  });

  test("with `watch` the folder is followed though the kernel does not watch, and the watcher goes with the plugin", async () => {
    const dir = folder();
    const { names, kernel } = await boot({ directory: dir, watch: true });
    write(dir, "late.md", "Late");
    await until(() => names().includes("late"), "a file dropped into the folder is a prompt");
    await kernel.unmount("prompts");
    expect(names()).toEqual([]);
  });
});

describe("a working folder's prompts", () => {
  test.each([
    ["with workspace off there is no way to read them", false, false],
    ["with workspace on the plugin reads <working folder>/.prompts, marked workspace", true, true],
  ])("%s", async (_what, workspace, offered) => {
    const work = folder();
    write(work, ".prompts/triage.md", "Triage");
    const { kernel } = await boot({ workspace });
    const service = kernel.root.get("userPromptsWorkspace");
    expect(service !== undefined).toBe(offered);
    if (service !== undefined) {
      const read = service.read(work);
      expect(read.prompts.map((one) => [one.id, one.entry.origin])).toEqual([["triage@workspace", UserPromptOrigin.Workspace]]);
      expect(read.refused).toEqual([]);
    }
  });
});

describe("the userPromptsFiles service", () => {
  test("names the folder, and refresh() lists a file written without a watcher (and in a second row's folder)", async () => {
    const dir = folder();
    const other = folder();
    const { names, kernel } = await boot({ directory: dir });
    await kernel.mount({ id: "second", module: "@agent-harness/plugin-prompts/UserDirectory", options: { directory: other, prefix: "o-" } } as never);
    const files = kernel.root.get("userPromptsFiles" as never) as unknown as { directory: string | null; refresh(): void };
    expect(files.directory).toBe(resolve(dir));
    write(dir, "fresh.md", "Fresh");
    write(other, "more.md", "More");
    expect(names()).toEqual([]);
    files.refresh();
    expect(names()).toEqual(["fresh", "o-more"]);
  });
});
