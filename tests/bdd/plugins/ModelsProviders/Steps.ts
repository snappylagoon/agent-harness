// The kernel is imported by path, not by its package name: the "name is spelled in one place" invariant forbids the literal in tests/.
import { expect } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { bootHarness, definePlugin } from "@agent-harness/kernel";
import type { IKernel, IKernelSnapshot, PluginStatus, RegistryKey } from "@agent-harness/kernel";
import { aiMessageText } from "@agent-harness/core/Messages";
import { isAiCallError } from "@agent-harness/core/generation/Result";
import type { IModelCatalogueEntry } from "@agent-harness/plugin-models/Entry";
import { isBindingEntry } from "@agent-harness/plugin-providers/Entry";
import { ScriptedBinding } from "@agent-harness/plugin-providers/Fake";
import { registryCatalogue, registryClient, resolveModel } from "@agent-harness/plugin-providers/Resolve";
import { isResolvedModel, resolveAddress } from "@agent-harness/core/models/Catalogue";
import { StepRegistry } from "../../Gherkin";

const PLUGINS = resolve(import.meta.dir, "../../../../packages");

export class ModelsProvidersWorld {
  kernel: IKernel | undefined;

  readonly log: string[] = [];

  readonly files = new Map<string, string>();

  answer = "";

  /** A client kept across a change of the registries. */
  held: ReturnType<typeof registryClient> | undefined;

  /** The model-file variables as they were before a scenario pointed them at its own files. */
  readonly environment = new Map<string, string | undefined>();

  private dir: string | undefined;

  get live(): IKernel {
    if (this.kernel === undefined) {
      throw new Error("no kernel booted yet");
    }
    return this.kernel;
  }

  get folder(): string {
    this.dir ??= mkdtempSync(join(tmpdir(), "models-providers-"));
    return this.dir;
  }

  snapshot(): IKernelSnapshot {
    return this.live.snapshot();
  }

  async dispose(): Promise<void> {
    await this.kernel?.dispose();
    for (const [name, before] of this.environment) {
      if (before === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = before;
      }
    }
    if (this.dir !== undefined) {
      rmSync(this.dir, { recursive: true, force: true });
    }
  }
}

export const modelsProvidersSteps = new StepRegistry<ModelsProvidersWorld>();

/** `<name>` placeholders in options become the written catalogue files' paths. */
function substitute(world: ModelsProvidersWorld, text: string): string {
  return text.replace(/<([\w.-]+)>/g, (whole, name: string) => world.files.get(name) ?? whole);
}

function options(world: ModelsProvidersWorld, text: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(substitute(world, text).replaceAll("\\", "/"));
  return parsed as Record<string, unknown>;
}

/** A module column is `cordis:name` for an in-test plugin and `<dir>/<Name>` for one of ours. */
function moduleOf(module: string): string {
  return module.startsWith("cordis:") ? module : `${PLUGINS}/plugin-${module.replace("/", "/src/")}.ts`.replaceAll("\\", "/");
}

function names(list: string): string[] {
  return list.split(",").map((name) => name.trim()).filter((name) => name !== "");
}

modelsProvidersSteps.step("a catalogue file {string} containing:", (world: ModelsProvidersWorld, name: string, text: string) => {
  const path = join(world.folder, name);
  writeFileSync(path, text);
  world.files.set(name, path);
  // the provider plugins find the model files by the environment, as in a deployment
  const variable = name === "model_labs.yaml" ? "AGENT_HARNESS_MODEL_LABS" : name === "model_providers.yaml" ? "AGENT_HARNESS_MODEL_PROVIDERS" : undefined;
  if (variable !== undefined) {
    if (!world.environment.has(variable)) {
      world.environment.set(variable, process.env[variable]);
    }
    process.env[variable] = path;
  }
});

modelsProvidersSteps.step("a kernel with the plugin rows:", async (world: ModelsProvidersWorld, table: string[][]) => {
  world.kernel = await bootHarness({
    plugins: [],
    builtins: {
      // a dependent that is told what happens in a registry (a registry is never replaced, so Cordis does not re-apply it)
      watcher: definePlugin({
        name: "watcher",
        inject: ["providers"],
        apply(ctx) {
          ctx.on("registry/changed", (change) => {
            if (change.registry === "providers") {
              world.log.push(`watcher saw providers ${change.kind} ${change.id}`);
            }
          });
        },
      }),
    },
  });
  for (const [id, module, raw] of table.slice(1)) {
    await world.live.mount({ id: id!, module: moduleOf(module!), options: options(world, raw!) });
  }
});

modelsProvidersSteps.step(
  "the plugin {string} is replaced by the module {string} with the options:",
  async (world: ModelsProvidersWorld, id: string, module: string, raw: string) => {
    await world.live.replace(id, { module: moduleOf(module), options: options(world, raw) });
  },
);

modelsProvidersSteps.step(
  "the plugin {string} is mounted again from {string} with the options:",
  async (world: ModelsProvidersWorld, id: string, module: string, raw: string) => {
    await world.live.mount({ id, module: moduleOf(module), options: options(world, raw) });
  },
);

modelsProvidersSteps.step("the plugin {string} is unmounted", async (world: ModelsProvidersWorld, id: string) => {
  await world.live.unmount(id);
});

modelsProvidersSteps.step("the {string} registry lists {string}", (world: ModelsProvidersWorld, key: string, list: string) => {
  expect(world.snapshot().registries[key as RegistryKey].map((row) => row.id).sort()).toEqual(names(list).sort());
});

modelsProvidersSteps.step("the {string} registry lists nothing", (world: ModelsProvidersWorld, key: string) => {
  expect(world.snapshot().registries[key as RegistryKey]).toEqual([]);
});

modelsProvidersSteps.step(
  "the snapshot lists the {string} entry {string} owned by {string}",
  (world: ModelsProvidersWorld, key: string, id: string, owner: string) => {
    expect(world.snapshot().registries[key as RegistryKey].find((row) => row.id === id)?.owner).toBe(owner);
  },
);

modelsProvidersSteps.step("the plugin {string} is {string}", (world: ModelsProvidersWorld, id: string, status: string) => {
  expect(world.snapshot().plugins.find((plugin) => plugin.id === id)?.status).toBe(status as PluginStatus);
});

modelsProvidersSteps.step(
  "the plugin {string} is {string} with an error mentioning {string}",
  (world: ModelsProvidersWorld, id: string, status: string, text: string) => {
    const found = world.snapshot().plugins.find((plugin) => plugin.id === id);
    expect(found?.status).toBe(status as PluginStatus);
    expect(found?.error ?? "").toContain(text);
  },
);

modelsProvidersSteps.step("the log contains {string}", (world: ModelsProvidersWorld, line: string) => {
  expect(world.log).toContain(line);
});

modelsProvidersSteps.step("the model {string} has the context window {int}", (world: ModelsProvidersWorld, id: string, tokens: number) => {
  const entry = world.live.root.models.require(id) as IModelCatalogueEntry;
  const input = (entry.capabilities?.["input"] ?? {}) as { maxTokens?: number };
  expect(input.maxTokens).toBe(tokens);
});

modelsProvidersSteps.step("resolving the model {string} gives the provider {string}", (world: ModelsProvidersWorld, id: string, provider: string) => {
  const resolved = resolveModel(world.live.root, id);
  expect(resolved.providerId).toBe(provider);
  expect(isBindingEntry(resolved.provider)).toBe(true);
});

modelsProvidersSteps.step("resolving the model {string} fails mentioning {string}", (world: ModelsProvidersWorld, id: string, text: string) => {
  expect(() => resolveModel(world.live.root, id)).toThrow(text);
});

modelsProvidersSteps.step("I ask {string} through the registries: {string}", async (world: ModelsProvidersWorld, model: string, prompt: string) => {
  const result = await registryClient(world.live.root).text(model, prompt);
  expect(isAiCallError(result)).toBe(false);
  if (!isAiCallError(result)) {
    world.answer = aiMessageText(result.message);
  }
});

modelsProvidersSteps.step("I hold a registry client", (world: ModelsProvidersWorld) => {
  world.held = registryClient(world.live.root);
});

modelsProvidersSteps.step("I ask the held client {string}: {string}", async (world: ModelsProvidersWorld, model: string, prompt: string) => {
  const result = await world.held?.text(model, prompt);
  expect(result === undefined || isAiCallError(result)).toBe(false);
  if (result !== undefined && !isAiCallError(result)) {
    world.answer = aiMessageText(result.message);
  }
});

modelsProvidersSteps.step("the answer is {string}", (world: ModelsProvidersWorld, text: string) => {
  expect(world.answer).toBe(text);
});

modelsProvidersSteps.step("the fake provider {string} has been sent {int} calls", (world: ModelsProvidersWorld, id: string, count: number) => {
  const entry = world.live.root.providers.require(id);
  expect(isBindingEntry(entry)).toBe(true);
  expect((entry.factory() as unknown as ScriptedBinding).requests).toHaveLength(count);
});

modelsProvidersSteps.step("asking {string} through the registries fails", async (world: ModelsProvidersWorld, model: string) => {
  const result = await registryClient(world.live.root).text(model, "hello");
  expect(isAiCallError(result)).toBe(true);
});

modelsProvidersSteps.step("the {string} registry contains {string}", (world: ModelsProvidersWorld, key: string, list: string) => {
  expect(world.snapshot().registries[key as RegistryKey].map((row) => row.id)).toEqual(expect.arrayContaining(names(list)));
});

modelsProvidersSteps.step(
  "the model {string} has the key {string}, the lab {string} and the card {string}",
  (world: ModelsProvidersWorld, id: string, key: string, lab: string, card: string) => {
    const entry = world.live.root.models.require(id) as IModelCatalogueEntry;
    expect(entry.key).toBe(key);
    expect(entry.lab?.id).toBe(lab);
    expect(entry.labModel?.id).toBe(card);
  },
);

modelsProvidersSteps.step(
  "resolving {string} through the registry catalogue gives the context window {int} and the card {string}",
  async (world: ModelsProvidersWorld, address: string, tokens: number, card: string) => {
    const resolved = await resolveAddress(registryCatalogue(world.live.root), address);
    expect(isResolvedModel(resolved)).toBe(true);
    if (isResolvedModel(resolved)) {
      expect(resolved.capabilities.input.maxTokens).toBe(tokens);
      expect(resolved.model.labModelId).toBe(card);
    }
  },
);

modelsProvidersSteps.step("the provider {string} is built from the connection region {string}", (world: ModelsProvidersWorld, id: string, region: string) => {
  const entry = world.live.root.providers.require(id);
  expect(isBindingEntry(entry)).toBe(true);
  expect(isBindingEntry(entry) ? entry.provider.connection["region"] : undefined).toBe(region);
});
