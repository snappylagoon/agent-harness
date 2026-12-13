import { expect } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { bootHarness } from "@agent-harness/kernel";
import type { IKernel, PluginStatus, RegistryKey } from "@agent-harness/kernel";
import type { ISkillFolderEntry } from "@agent-harness/plugin-skills/Directory";

import { StepRegistry } from "../../Gherkin";
import { plugins } from "./Plugins";
import type { Log } from "./Plugins";

export class SeamsWorld {
  kernel: IKernel | undefined;

  readonly log: Log = [];

  readonly dir = mkdtempSync(join(tmpdir(), "plugin-seams-")).replaceAll("\\", "/");

  result: unknown;

  failure: Error | undefined;

  get live(): IKernel {
    if (this.kernel === undefined) {
      throw new Error("no kernel booted yet");
    }
    return this.kernel;
  }

  /** Options written in a scenario may name the scenario's temp folder as `{dir}`. */
  options(json: string | undefined): Record<string, unknown> {
    return json === undefined || json === "" ? {} : (JSON.parse(json.replaceAll("{dir}", this.dir)) as Record<string, unknown>);
  }

  async dispose(): Promise<void> {
    await this.kernel?.dispose();
    try {
      rmSync(this.dir, { recursive: true, force: true });
    } catch (error) {
      // a libSQL file stays open on Windows after close(): the folder is left for the OS temp cleanup
      if ((error as NodeJS.ErrnoException).code !== "EBUSY") {
        throw error;
      }
    }
  }
}

export const steps = new StepRegistry<SeamsWorld>();

function names(list: string): string[] {
  return list.split(",").map((name) => name.trim()).filter((name) => name !== "");
}

steps.step("a kernel", async (world: SeamsWorld) => {
  world.kernel = await bootHarness({ plugins: [], builtins: plugins(world.log) });
});

steps.step("I mount {string} as {string}", async (world: SeamsWorld, plugin: string, id: string) => {
  await world.live.mount({ id, module: `cordis:${plugin}`, options: {} });
});

steps.step("I mount {string} as {string} with options {string}", async (world: SeamsWorld, plugin: string, id: string, options: string) => {
  await world.live.mount({ id, module: `cordis:${plugin}`, options: world.options(options) });
});

steps.step("I remount {string} with options {string}", async (world: SeamsWorld, id: string, options: string) => {
  await world.live.replace(id, { options: world.options(options) });
});

steps.step("I remount {string}", async (world: SeamsWorld, id: string) => {
  await world.live.replace(id);
});

steps.step("I unmount {string}", async (world: SeamsWorld, id: string) => {
  await world.live.unmount(id);
});

steps.step("the file {string} in the temp folder contains:", (world: SeamsWorld, path: string, content: string) => {
  const full = join(world.dir, path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
});

steps.step("the plugin {string} is {string}", (world: SeamsWorld, id: string, status: string) => {
  expect(world.live.snapshot().plugins.find((plugin) => plugin.id === id)?.status).toBe(status as PluginStatus);
});

steps.step("the plugin {string} is {string} with an error mentioning {string}", (world: SeamsWorld, id: string, status: string, text: string) => {
  const found = world.live.snapshot().plugins.find((plugin) => plugin.id === id);
  expect(found?.status).toBe(status as PluginStatus);
  expect(found?.error ?? "").toContain(text);
});

steps.step("the {string} registry lists {string}", (world: SeamsWorld, key: string, list: string) => {
  expect(world.live.root[key as RegistryKey].ids().sort()).toEqual(names(list).sort());
});

steps.step("the {string} registry lists nothing", (world: SeamsWorld, key: string) => {
  expect(world.live.root[key as RegistryKey].ids()).toEqual([]);
});

steps.step("the tool {string} is described as {string}", (world: SeamsWorld, id: string, text: string) => {
  expect(world.live.root.tools.require(id).description).toContain(text);
});

steps.step("I call the tool {string} with {string}", async (world: SeamsWorld, id: string, input: string) => {
  world.failure = undefined;
  try {
    world.result = await world.live.root.tools.require(id).handler(world.options(input), { signal: new AbortController().signal });
  } catch (error) {
    world.failure = error as Error;
  }
});

steps.step("the call answers containing {string}", (world: SeamsWorld, text: string) => {
  expect(world.failure).toBeUndefined();
  expect(String(world.result)).toContain(text);
});

steps.step("the call fails mentioning {string}", (world: SeamsWorld, text: string) => {
  expect(world.failure?.message ?? "").toContain(text);
});

steps.step("calling the tool {string} is refused mentioning {string}", (world: SeamsWorld, id: string, text: string) => {
  expect(() => world.live.root.tools.require(id)).toThrow(text);
});

steps.step("the skill {string} renders as {string}", (world: SeamsWorld, id: string, text: string) => {
  expect(world.live.root.skills.require(id).render()).toBe(text);
});

steps.step("the skill {string} rendered with {string} is {string}", (world: SeamsWorld, id: string, inputs: string, text: string) => {
  expect(world.live.root.skills.require(id).render(world.options(inputs) as Record<string, string>)).toBe(text);
});

steps.step("the skill {string} is described as {string}", (world: SeamsWorld, id: string, text: string) => {
  expect(world.live.root.skills.require(id).description).toBe(text);
});

steps.step("the skill {string} comes from the temp folder", (world: SeamsWorld, id: string) => {
  expect((world.live.root.skills.require(id) as ISkillFolderEntry).directory.replaceAll("\\", "/")).toStartWith(world.dir);
});

steps.step("the database file {string} exists", (world: SeamsWorld, name: string) => {
  expect(existsSync(join(world.dir, name))).toBe(true);
});

steps.step("the storage seam reports {string}", (world: SeamsWorld, kind: string) => {
  expect(world.live.root.storage.kind).toBe(kind);
});

steps.step("the log is:", (world: SeamsWorld, text: string) => {
  expect(world.log).toEqual(text.split("\n").map((line) => line.trim()).filter((line) => line !== ""));
});

steps.step("the log contains {string}", (world: SeamsWorld, line: string) => {
  expect(world.log).toContain(line);
});

steps.step("the clock reads {string}", (world: SeamsWorld, iso: string) => {
  expect(world.live.root.clock.now().toISOString()).toBe(iso);
});

steps.step("the clock is advanced by {int} seconds", (world: SeamsWorld, seconds: number) => {
  (world.live.root.clock as unknown as { advance(seconds: number): void }).advance(seconds);
});

steps.step("the clock sleeps {int} seconds", async (world: SeamsWorld, seconds: number) => {
  await world.live.root.clock.sleep(seconds);
});
