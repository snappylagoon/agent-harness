// The kernel is imported by path, not by its package name: the "name is spelled in one place" invariant forbids the literal in tests/.
import { expect } from "bun:test";

import { bootHarness, parsePluginsYaml } from "@agent-harness/kernel";
import type { IKernel, IKernelSnapshot, PluginStatus, RegistryKey } from "@agent-harness/kernel";

import { StepRegistry } from "../../Gherkin";
import { plugins } from "./KernelPlugins";
import type { Log } from "./KernelPlugins";

/** The world of the kernel scenarios: one kernel, the log its plugins write, the registry change events it announced. */
export class KernelWorld {
  kernel: IKernel | undefined;

  readonly log: Log = [];

  readonly events: string[] = [];

  /** Where the event list stood at the last "then the change events" check. */
  seen = 0;

  get live(): IKernel {
    if (this.kernel === undefined) {
      throw new Error("no kernel booted yet");
    }
    return this.kernel;
  }

  snapshot(): IKernelSnapshot {
    return this.live.snapshot();
  }

  async dispose(): Promise<void> {
    await this.kernel?.dispose();
  }
}

export const kernelSteps = new StepRegistry<KernelWorld>();

async function boot(world: KernelWorld, rows: { id: string; module: string; options?: Record<string, unknown>; enabled?: boolean }[]): Promise<void> {
  // boot empty, listen, then mount, so the listener sees every registration
  world.kernel = await bootHarness({ plugins: [], builtins: plugins(world.log) });
  world.live.root.on("registry/changed", (change) => void world.events.push(`${change.registry} ${change.kind} ${change.id}`));
  for (const row of rows) {
    await world.live.mount(row);
  }
}

function lines(text: string): string[] {
  return text.split("\n").map((line) => line.trim()).filter((line) => line !== "");
}

function names(list: string): string[] {
  return list.split(",").map((name) => name.trim()).filter((name) => name !== "");
}

kernelSteps.step("a kernel with the plugins:", async (world: KernelWorld, table: string[][]) => {
  await boot(
    world,
    table.slice(1).map(([id, plugin]) => ({ id: id!, module: `cordis:${plugin}` })),
  );
});

kernelSteps.step("a kernel booted from this plugins file:", async (world: KernelWorld, yaml: string) => {
  await boot(world, parsePluginsYaml(yaml).plugins);
});

kernelSteps.step("the plugins file becomes:", async (world: KernelWorld, yaml: string) => {
  await world.live.sync(parsePluginsYaml(yaml).plugins);
});

kernelSteps.step("the plugin {string} is replaced by {string}", async (world: KernelWorld, id: string, plugin: string) => {
  await world.live.replace(id, { module: `cordis:${plugin}` });
});

kernelSteps.step("the plugin {string} is unmounted", async (world: KernelWorld, id: string) => {
  await world.live.unmount(id);
});

kernelSteps.step("the log is:", (world: KernelWorld, text: string) => {
  expect(world.log).toEqual(lines(text));
});

kernelSteps.step("the log contains {string}", (world: KernelWorld, line: string) => {
  expect(world.log).toContain(line);
});

kernelSteps.step("the plugin {string} is {string}", (world: KernelWorld, id: string, status: string) => {
  expect(world.snapshot().plugins.find((plugin) => plugin.id === id)?.status).toBe(status as PluginStatus);
});

kernelSteps.step(
  "the plugin {string} is {string} with an error mentioning {string}",
  (world: KernelWorld, id: string, status: string, text: string) => {
    const found = world.snapshot().plugins.find((plugin) => plugin.id === id);
    expect(found?.status).toBe(status as PluginStatus);
    expect(found?.error ?? "").toContain(text);
  },
);

kernelSteps.step("the service {string} is provided by {string}", (world: KernelWorld, key: string, provider: string) => {
  expect(world.snapshot().services[key]).toBe(provider);
});

kernelSteps.step("the service {string} is not provided", (world: KernelWorld, key: string) => {
  expect(world.snapshot().services[key]).toBeUndefined();
});

kernelSteps.step("the {string} registry lists {string}", (world: KernelWorld, key: string, list: string) => {
  expect(world.snapshot().registries[key as RegistryKey].map((row) => row.id).sort()).toEqual(names(list).sort());
});

kernelSteps.step("the {string} registry lists nothing", (world: KernelWorld, key: string) => {
  expect(world.snapshot().registries[key as RegistryKey]).toEqual([]);
});

kernelSteps.step("the kernel has no plugins", (world: KernelWorld) => {
  expect(world.snapshot().plugins).toEqual([]);
});

kernelSteps.step(
  "the snapshot has the plugin {string} as {string} providing {string}",
  (world: KernelWorld, id: string, status: string, provides: string) => {
    const found = world.snapshot().plugins.find((plugin) => plugin.id === id);
    expect(found?.status).toBe(status as PluginStatus);
    expect(found?.provides).toEqual(names(provides));
  },
);

kernelSteps.step("the snapshot lists the {string} entry {string} owned by {string}", (world: KernelWorld, key: string, id: string, owner: string) => {
  expect(world.snapshot().registries[key as RegistryKey].find((row) => row.id === id)?.owner).toBe(owner);
});

kernelSteps.step("the change events are:", (world: KernelWorld, text: string) => {
  expect(world.events).toEqual(lines(text));
  world.seen = world.events.length;
});

kernelSteps.step("the change events then gain:", (world: KernelWorld, text: string) => {
  // a plugin's effects are undone in reverse order, which is not a promise: compare as a set
  expect(world.events.slice(world.seen).sort()).toEqual(lines(text).sort());
  world.seen = world.events.length;
});

kernelSteps.step("reading this plugins file fails mentioning {string}:", (_world: KernelWorld, text: string, yaml: string) => {
  expect(() => parsePluginsYaml(yaml)).toThrow(text);
});
