import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { bootHarness } from "@agent-harness/kernel";
import type { IKernel } from "@agent-harness/kernel";
import { CommandRefused, parseCommandFile } from "@agent-harness/plugin-commands";
import type { ICommandRefusal } from "@agent-harness/plugin-commands";
import { CommandOrigin } from "@agent-harness/kernel";

// The directory plugin (docs/COMMANDS.md, "Command files"): parse, namespace, refusal keeps the last good set, hot reload, unmount, workspace.

const dirs: string[] = [];
const kernels: IKernel[] = [];

afterEach(async () => {
  await Promise.all(kernels.splice(0).map((kernel) => kernel.dispose()));
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const folder = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "commands-"));
  dirs.push(dir);
  return dir;
};
const write = (dir: string, name: string, text: string): void => {
  mkdirSync(join(dir, ...name.split("/").slice(0, -1)), { recursive: true });
  writeFileSync(join(dir, name), text);
};
const REVIEW = "---\ndescription: Review it\narguments:\n  - name: focus\n    description: where\n---\nReview $focus";

async function boot(options: Record<string, unknown>, watch = false): Promise<{ kernel: IKernel; refusals: ICommandRefusal[]; names: () => string[] }> {
  const kernel = await bootHarness({ plugins: [{ id: "cmds", module: "@agent-harness/plugin-commands/Directory", options }] as never });
  kernels.push(kernel);
  const refusals: ICommandRefusal[] = [];
  kernel.root.on("commands/refused", (refusal) => void refusals.push(refusal));
  if (watch) {
    kernel.watch();
  }
  return { kernel, refusals, names: () => kernel.root.commands.list().map((row) => (row.entry.name ?? row.id)).sort() };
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

describe("reading a folder", () => {
  test("a file is a prompt command named by its file, a subfolder is a namespace, the prefix is applied, README is not a command", async () => {
    const dir = folder();
    write(dir, "review.md", REVIEW);
    write(dir, "git/status.md", "Say what changed");
    write(dir, "README.md", "not a command");
    const { names, kernel } = await boot({ directory: dir, prefix: "x-" });
    expect(names()).toEqual(["x-git:status", "x-review"]);
    const review = kernel.root.commands.list().find((row) => row.entry.name === "x-review")!;
    expect(review.entry).toMatchObject({ kind: "prompt", origin: CommandOrigin.User, description: "Review it", template: "Review $focus", arguments: [{ name: "focus", description: "where", required: false, type: "string" }] });
  });

  test.each([
    ["front matter that is not YAML", "---\nname: [unclosed\n---\nbody"],
    ["a name that is no command name", "---\nname: Bad Name\n---\nbody"],
    ["an enum argument without choices", "---\narguments:\n  - { name: a, type: enum }\n---\nbody"],
    ["no text after the front matter", "---\ndescription: empty\n---\n"],
    ["a flag that is not a boolean", "---\nconfirm: yes please\n---\nbody"],
  ])("a file with %s is a CommandRefused naming the file", (_what, text) => {
    expect(() => parseCommandFile(text, "/x/a.md", [], "a", CommandOrigin.User)).toThrow(CommandRefused);
    expect(() => parseCommandFile(text, "/x/a.md", [], "a", CommandOrigin.User)).toThrow("/x/a.md");
  });

  test("a folder that is not there has no commands and is no error; create makes it", async () => {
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
    const text = () => kernel.root.commands.get(kernel.root.commands.ids()[0]!)?.template;
    expect(text()).toBe("Review $focus");

    write(dir, "other.md", "Other");
    await until(() => names().includes("other"), "the added file is registered");

    write(dir, "review.md", `${REVIEW} again`);
    await until(() => kernel.root.commands.list().some((row) => row.entry.template === "Review $focus again"), "the edit is followed");

    write(dir, "review.md", "---\nname: [broken\n---\nbody");
    await until(() => refusals.length > 0, "the bad file is refused");
    expect(refusals[0]!.message).toContain("review.md");
    expect(kernel.root.commands.list().some((row) => row.entry.template === "Review $focus again")).toBe(true);

    rmSync(join(dir, "other.md"));
    await until(() => !names().includes("other"), "the removed file is gone");
    expect(names()).toEqual(["review"]);
  });

  test("with `watch` the folder is followed though the kernel does not watch, and the watcher goes with the plugin", async () => {
    const dir = folder();
    const { names, kernel } = await boot({ directory: dir, watch: true });
    write(dir, "late.md", "Late");
    await until(() => names().includes("late"), "a file dropped into the folder is a command");
    await kernel.unmount("cmds");
    expect(names()).toEqual([]);
  });

  test("a file that is fixed and then broken the same way is announced again", async () => {
    const dir = folder();
    write(dir, "review.md", REVIEW);
    const { kernel, refusals } = await boot({ directory: dir }, true);
    const broken = "---\nname: [broken\n---\nbody";
    write(dir, "review.md", broken);
    await until(() => refusals.length === 1, "the bad file is refused");
    write(dir, "review.md", `${REVIEW} fixed`);
    await until(() => kernel.root.commands.list().some((row) => row.entry.template === "Review $focus fixed"), "the file is fixed");
    write(dir, "review.md", broken);
    await until(() => refusals.length === 2, "the same breakage is announced again");
  }, 20000);

  test("with `watch` the folder is still followed after the kernel stops watching", async () => {
    const dir = folder();
    const kernel = await bootHarness({ plugins: [] });
    kernels.push(kernel);
    kernel.watch();
    await kernel.mount({ id: "cmds", module: "@agent-harness/plugin-commands/Directory", options: { directory: dir, watch: true } } as never);
    const names = (): string[] => kernel.root.commands.list().map((row) => row.entry.name ?? row.id);
    kernel.unwatch();
    write(dir, "late.md", "Late");
    await until(() => names().includes("late"), "a file dropped into the folder is a command though the kernel unwatched");
  });

  test("unmounting the plugin removes its commands", async () => {
    const dir = folder();
    write(dir, "review.md", REVIEW);
    const { kernel, names } = await boot({ directory: dir });
    expect(names()).toEqual(["review"]);
    await kernel.unmount("cmds");
    expect(names()).toEqual([]);
  });
});

describe("a working folder's commands", () => {
  test.each([
    ["with workspace off there is no way to read them", false, false],
    ["with workspace on the plugin reads <working folder>/.commands, marked workspace", true, true],
  ])("%s", async (_what, workspace, offered) => {
    const work = folder();
    write(work, ".commands/triage.md", "Triage");
    const { kernel } = await boot({ workspace });
    const service = kernel.root.get("commandsWorkspace");
    expect(service !== undefined).toBe(offered);
    if (service !== undefined) {
      const read = service.read(work);
      expect(read.commands.map((one) => [one.id, one.entry.origin])).toEqual([["triage@workspace", CommandOrigin.Workspace]]);
      expect(read.refused).toEqual([]);
    }
  });

  test("a refused file of the working folder is named, the others are read", async () => {
    const work = folder();
    write(work, ".commands/good.md", "Good");
    write(work, ".commands/bad.md", "---\nname: [x\n---\nbody");
    const service = (await boot({ workspace: true })).kernel.root.get("commandsWorkspace")!;
    const read = service.read(work);
    expect(read.commands.map((one) => one.id)).toEqual(["good@workspace"]);
    expect(read.refused.join("\n")).toContain("bad.md");
  });
});

describe("the commandsFiles service", () => {
  test("names the folder, and refresh() lists a file written without a watcher (and in a second row's folder)", async () => {
    const dir = folder();
    const other = folder();
    const { names, kernel } = await boot({ directory: dir });
    await kernel.mount({ id: "second", module: "@agent-harness/plugin-commands/Directory", options: { directory: other, prefix: "o-" } } as never);
    const files = kernel.root.get("commandsFiles" as never) as unknown as { directory: string | null; refresh(): void };
    expect(files.directory).toBe(resolve(dir));
    write(dir, "fresh.md", "Fresh");
    write(other, "more.md", "More");
    expect(names()).toEqual([]);
    files.refresh();
    expect(names()).toEqual(["fresh", "o-more"]);
  });
});
