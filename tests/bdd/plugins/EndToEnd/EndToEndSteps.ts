// The kernel and the plugins are imported by path: the "name is spelled in one place" invariant forbids the package name in tests/.
import { expect } from "bun:test";
import { mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { existsSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { bootHarness, parsePluginsYaml } from "@agent-harness/kernel";
import type { IKernel, IKernelSnapshot, ReloadResult } from "@agent-harness/kernel";
import type { HarnessRouter } from "@agent-harness/plugin-harnesses/Router";
import { registryClient } from "@agent-harness/plugin-providers/Resolve";
import { AiAgent } from "@agent-harness/agent/Agent";
import { aiAgentResponseOutputText } from "@agent-harness/agent/Response";
import { isAiCallError } from "@agent-harness/core/generation/Result";
import { aiMessageText } from "@agent-harness/core/Messages";
import { HARNESS_NAME } from "@agent-harness/core/Identity";
import { ScriptedGenerator, answer } from "../../../agent/EngineSupport";
import { StepRegistry } from "../../Gherkin";
import { removeWorkDir } from "../../RemoveWorkDir";
import { newWorkDir } from "../../WorkDirs";

const REPO = resolve(import.meta.dir, "../../../..").replaceAll("\\", "/");
const STUB = `${REPO}/tests/bdd/plugins/Harnesses/StubCli.ts`;
const STUB_PI = `${REPO}/tests/bdd/plugins/Harnesses/StubPi.ts`;
/** A feature says `<own>` for our own loop, whatever it is called. */
function named(text: string): string {
  return text.replaceAll("<own>", HARNESS_NAME);
}

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

/** One scenario's world: a project folder of plugin sources and data, a kernel booted from the plugins file in it, and what it saw. */
export class EndToEndWorld {
  /** Inside the repository, so bare imports (the kernel, Cordis, zod) resolve from the plugin sources as they do for real plugins. */
  readonly dir = newWorkDir(import.meta.dir);

  kernel: IKernel | undefined;

  readonly results: ReloadResult[] = [];

  readonly events: string[] = [];

  /** Turns started and not yet finished, by name. */
  readonly slow = new Map<string, Promise<string>>();

  /** What the plugins of a scenario write into (the follower plugin of the hook scenarios). */
  readonly log: string[] = [];

  maxSwaps: number | undefined;

  /** Where a row's package specifier is resolved from; the kernel's default (the working directory) unless a scenario moves it. */
  baseUrl: string | undefined;

  answer: string | undefined;

  readonly bundles = new Map<string, string | undefined>();

  failure: string | undefined;

  rssBaseline = 0;

  readonly configOutcomes: { error?: string }[] = [];

  /** How many syncs of the plugins file had happened when it was last edited. */
  syncMark = 0;

  constructor() {
    mkdirSync(this.dir, { recursive: true });
    (globalThis as Record<string, unknown>)["__endToEndLog"] = this.log;
  }

  get live(): IKernel {
    if (this.kernel === undefined) {
      throw new Error("no kernel booted yet");
    }
    return this.kernel;
  }

  get router(): HarnessRouter {
    return this.live.root.harnessRouter;
  }

  snapshot(): IKernelSnapshot {
    return this.live.snapshot();
  }

  /** `$REPO`, `$WORK`, `$STUB`, `$STUBPI` and `$KERNEL` name the repository, the scenario's folder, the stub claude and pi CLIs and the kernel package in anything a feature writes. */
  fill(text: string): string {
    return text.replaceAll("$REPO", REPO).replaceAll("$WORK", this.dir).replaceAll("$STUBPI", STUB_PI).replaceAll("$STUB", STUB).replaceAll("$KERNEL", `@${HARNESS_NAME}/kernel`);
  }

  path(relative: string): string {
    return join(this.dir, relative);
  }

  write(relative: string, text: string): void {
    mkdirSync(dirname(this.path(relative)), { recursive: true });
    writeFileSync(this.path(relative), this.fill(text));
  }

  /** The environment's model files before this scenario pointed them at its own folder's. */
  private readonly environment = new Map<string, string | undefined>();

  /** The provider plugins find the model files by the environment: a folder that has them is the one the kernel reads. */
  private useModelFiles(): void {
    for (const [name, file] of [["AGENT_HARNESS_MODEL_LABS", "model_labs.yaml"], ["AGENT_HARNESS_MODEL_PROVIDERS", "model_providers.yaml"]] as const) {
      if (existsSync(this.path(file))) {
        this.environment.set(name, process.env[name]);
        process.env[name] = this.path(file);
      }
    }
  }

  private restoreEnvironment(): void {
    for (const [name, before] of this.environment) {
      if (before === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = before;
      }
    }
    this.environment.clear();
  }

  async boot(relative: string): Promise<void> {
    this.useModelFiles();
    const file = this.path(relative);
    const rows = parsePluginsYaml(readFileSync(file, "utf8"), file).plugins;
    this.kernel = await bootHarness({
      plugins: rows,
      ...(this.baseUrl === undefined ? {} : { baseUrl: this.baseUrl }),
      reload: {
        cacheDir: this.path("cache"),
        debounceMs: 30,
        sweepEvery: 25,
        ...(this.maxSwaps === undefined ? {} : { maxSwapsBeforeRecycle: this.maxSwaps }),
        onResult: (result) => void this.results.push(result),
      },
    });
    this.live.root.on("harness/released", (event: { id: string }) => void this.events.push(`released ${event.id}`));
    this.live.watch({ config: file, onConfigSync: (outcome) => void this.configOutcomes.push(outcome) });
  }

  /** A model asked through the registries only: the models and providers that are mounted now. */
  async ask(model: string, prompt: string): Promise<string> {
    const result = await registryClient(this.live.root).text(model, prompt);
    if (isAiCallError(result)) {
      return `error: ${result.message}`;
    }
    return aiMessageText(result.message);
  }

  /** An agent turn: the agent's model is resolved through the registries, its harness chosen by the router. */
  async turn(harness: string, prompt: string, model: string): Promise<string> {
    try {
      const chosen = await this.router.harnessFor(named(harness), { cwd: process.cwd() });
      // our own loop answers with the registry's model; a CLI harness answers from the CLI (the agent's model is not used)
      const client = chosen === null ? registryClient(this.live.root) : new ScriptedGenerator(answer("unused"));
      const agent = new AiAgent("worker", { model, client, harness: chosen, instructions: "Be brief.", approver: async () => true } as never);
      return aiAgentResponseOutputText(await agent.request(prompt)) ?? "";
    } catch (error) {
      return `error: ${error instanceof Error ? error.message : String(error)}`;
    }
  }

  async tool(id: string, input: Record<string, unknown>): Promise<string> {
    try {
      return String(await this.live.root.tools.require(id).handler(input, { signal: new AbortController().signal }));
    } catch (error) {
      return `error: ${error instanceof Error ? error.message : String(error)}`;
    }
  }

  skill(id: string): string {
    try {
      return this.live.root.skills.require(id).render();
    } catch (error) {
      return `error: ${error instanceof Error ? error.message : String(error)}`;
    }
  }

  /** Retry `read` until it gives `expected` (edits reach the kernel through file watchers) or the time is up. */
  async eventually(what: string, read: () => Promise<string> | string, expected: string, seconds: number): Promise<void> {
    const until = Date.now() + seconds * 1000;
    let last = "";
    for (;;) {
      last = await read();
      if (last === expected) {
        return;
      }
      if (Date.now() > until) {
        throw new Error(`after ${seconds} s ${what} gave ${JSON.stringify(last)}, not ${JSON.stringify(expected)}; reloads: ${JSON.stringify(this.results.slice(-4))}`);
      }
      await sleep(40);
    }
  }

  plugin(id: string): IKernelSnapshot["plugins"][number] {
    const found = this.snapshot().plugins.find((one) => one.id === id);
    if (found === undefined) {
      throw new Error(`no plugin row "${id}" (rows: ${this.snapshot().plugins.map((one) => one.id).join(", ")})`);
    }
    return found;
  }

  async dispose(): Promise<void> {
    // the folder goes even when the kernel fails to dispose
    try {
      await this.kernel?.dispose();
    } finally {
      this.restoreEnvironment();
      delete (globalThis as Record<string, unknown>)["__endToEndLog"];
      await removeWorkDir(this.dir);
    }
  }
}

export const endToEndSteps = new StepRegistry<EndToEndWorld>();
const steps = endToEndSteps;

function names(list: string): string[] {
  return list.split(",").map((name) => name.trim()).filter((name) => name !== "");
}

// --- the project and the kernel ---

steps.step("the file {string} contains:", (world: EndToEndWorld, file: string, text: string) => {
  world.write(file, text);
});

steps.step("the file {string} is overwritten with:", (world: EndToEndWorld, file: string, text: string) => {
  world.write(file, text);
});

steps.step("in the file {string} {string} is replaced by {string}", (world: EndToEndWorld, file: string, from: string, to: string) => {
  const current = readFileSync(world.path(file), "utf8");
  expect(current).toContain(from);
  world.write(file, current.replace(from, to));
});

steps.step("a workspace package {string} whose source is the folder {string}", (world: EndToEndWorld, name: string, folder: string) => {
  // what a workspace install does: node_modules/<name> is a link to the package folder, so it resolves to a real source file
  const link = world.path(`node_modules/${name}`);
  mkdirSync(dirname(link), { recursive: true });
  symlinkSync(world.path(folder), link, "junction");
});

steps.step("package specifiers are resolved from the scenario's folder", (world: EndToEndWorld) => {
  world.baseUrl = `${pathToFileURL(world.dir).href}/`;
});

steps.step("the recycle is advised after {int} swaps", (world: EndToEndWorld, swaps: number) => {
  world.maxSwaps = swaps;
});

steps.step("a kernel booted from {string}, watching its sources and the file", async (world: EndToEndWorld, file: string) => {
  await world.boot(file);
});

steps.step("the plugin {string} is {string}", (world: EndToEndWorld, id: string, status: string) => {
  expect(world.plugin(id).status).toBe(status as never);
});

steps.step("the plugin {string} is {string} with an error mentioning {string}", (world: EndToEndWorld, id: string, status: string, text: string) => {
  expect(world.plugin(id).status).toBe(status as never);
  expect(world.plugin(id).error ?? "").toContain(text);
});

steps.step("the plugins {string} all run from a bundle", (world: EndToEndWorld, list: string) => {
  for (const id of names(list)) {
    expect(world.plugin(id).via).toBe("reloader");
    expect(world.plugin(id).bundle?.length ?? 0).toBeGreaterThan(0);
  }
});

steps.step("the plugin {string} has swapped {int} times", (world: EndToEndWorld, id: string, count: number) => {
  expect(world.plugin(id).swaps).toBe(count);
});

steps.step("within {int} seconds the plugin {string} has swapped {int} times", async (world: EndToEndWorld, seconds: number, id: string, count: number) => {
  await world.eventually(`the swaps of ${id}`, () => String(world.plugin(id).swaps), String(count), seconds);
});

steps.step("the bundle of {string} is remembered as {string}", (world: EndToEndWorld, id: string, name: string) => {
  world.bundles.set(name, world.plugin(id).bundle);
});

steps.step("the bundle of {string} differs from {string}", (world: EndToEndWorld, id: string, name: string) => {
  const before = world.bundles.get(name);
  expect(before).toBeDefined();
  expect(world.plugin(id).bundle).not.toBe(before);
});

steps.step("the bundle of {string} is still {string}", (world: EndToEndWorld, id: string, name: string) => {
  expect(world.plugin(id).bundle).toBe(world.bundles.get(name));
});

steps.step("the last reload of {string} was {string} at the {string} stage", (world: EndToEndWorld, id: string, status: string, stage: string) => {
  expect(world.plugin(id).lastReload?.status).toBe(status as never);
  expect(world.plugin(id).lastReload?.stage).toBe(stage as never);
  expect(world.plugin(id).lastReload?.error?.length ?? 0).toBeGreaterThan(0);
});

// --- asking, through the registries only ---

steps.step("I ask the model {string}: {string}", async (world: EndToEndWorld, model: string, prompt: string) => {
  world.answer = await world.ask(model, prompt);
});

steps.step("the answer is {string}", (world: EndToEndWorld, text: string) => {
  expect(world.answer).toBe(text);
});

steps.step("the answer mentions {string}", (world: EndToEndWorld, text: string) => {
  expect(world.answer ?? "").toContain(text);
});

steps.step("within {int} seconds asking the model {string} gives {string}", async (world: EndToEndWorld, seconds: number, model: string, text: string) => {
  await world.eventually(`asking ${model}`, () => world.ask(model, "hello"), text, seconds);
});

steps.step("I run an agent turn on {string} with the model {string}: {string}", async (world: EndToEndWorld, harness: string, model: string, prompt: string) => {
  world.answer = await world.turn(harness, prompt, model);
});

steps.step("within {int} seconds an agent turn on {string} answers {string}", async (world: EndToEndWorld, seconds: number, harness: string, text: string) => {
  await world.eventually(`a turn on ${harness}`, () => world.turn(harness, "hello", "bedrock-eu:eu.test.alpha"), text, seconds);
});

steps.step("I call the tool {string} with the name {string}", async (world: EndToEndWorld, id: string, name: string) => {
  world.answer = await world.tool(id, { name });
});

steps.step("within {int} seconds the tool {string} greets {string} with {string}", async (world: EndToEndWorld, seconds: number, id: string, name: string, text: string) => {
  await world.eventually(`the tool ${id}`, () => world.tool(id, { name }), text, seconds);
});

steps.step("I call the tool {string} for the time", async (world: EndToEndWorld, id: string) => {
  world.answer = await world.tool(id, { timezone: "UTC" });
});

steps.step("within {int} seconds the skill {string} renders {string}", async (world: EndToEndWorld, seconds: number, id: string, text: string) => {
  await world.eventually(`the skill ${id}`, () => world.skill(id), text, seconds);
});

steps.step("the skill {string} renders {string}", (world: EndToEndWorld, id: string, text: string) => {
  expect(world.skill(id)).toBe(text);
});

// --- the registries ---

steps.step("the {string} registry lists {string}", (world: EndToEndWorld, registry: string, list: string) => {
  const ids = (world.live.root as unknown as Record<string, { ids(): string[] }>)[registry]!.ids();
  expect(ids.sort()).toEqual(names(named(list)).sort());
});

steps.step("within {int} seconds the {string} registry lists {string}", async (world: EndToEndWorld, seconds: number, registry: string, list: string) => {
  const ids = (): string => (world.live.root as unknown as Record<string, { ids(): string[] }>)[registry]!.ids().sort().join(", ");
  await world.eventually(`the ${registry} registry`, ids, names(named(list)).sort().join(", "), seconds);
});

steps.step("within {int} seconds the {string} registry lists nothing", async (world: EndToEndWorld, seconds: number, registry: string) => {
  const ids = (): string => (world.live.root as unknown as Record<string, { ids(): string[] }>)[registry]!.ids().join(", ");
  await world.eventually(`the ${registry} registry`, ids, "", seconds);
});

steps.step("the {string} registry lists nothing", (world: EndToEndWorld, registry: string) => {
  expect((world.live.root as unknown as Record<string, { ids(): string[] }>)[registry]!.ids()).toEqual([]);
});

steps.step("the {string} registry entry {string} is owned by {string}", (world: EndToEndWorld, registry: string, id: string, owner: string) => {
  const rows = world.snapshot().registries[registry as keyof IKernelSnapshot["registries"]];
  expect(rows.find((row) => row.id === id)?.owner).toBe(owner);
});

steps.step("the router builds a harness named {string} for {string}", async (world: EndToEndWorld, name: string, id: string) => {
  const harness = await world.router.harnessFor(named(id), { cwd: process.cwd() });
  expect(harness?.name).toBe(name);
});

steps.step("the storage seam is {string}", (world: EndToEndWorld, kind: string) => {
  expect(world.live.root.storage.kind).toBe(kind);
});

// --- a turn in flight while its plugin is swapped ---

steps.step("I start the slow turn {string} on {string}", async (world: EndToEndWorld, name: string, harness: string) => {
  world.slow.set(name, world.turn(harness, "hello", "bedrock-eu:eu.test.alpha"));
  // the turn has built its harness and is waiting on the CLI
  await world.eventually("the harness to be built", () => String(world.router.route(harness).entry !== undefined), "true", 5);
  await sleep(300);
});

steps.step("the slow turn {string} finishes with {string}", async (world: EndToEndWorld, name: string, text: string) => {
  expect(await world.slow.get(name)).toBe(text);
});

steps.step("the harness of {string} was released after its turn", async (world: EndToEndWorld, id: string) => {
  await world.eventually("the old harness to be released", () => String(world.events.includes(`released ${id}`)), "true", 5);
});

// --- reload, sweep, memory ---

steps.step("I reload {string}", async (world: EndToEndWorld, id: string) => {
  const result = await world.live.reload(id);
  expect(result.id).toBe(id);
});

steps.step("each of the plugins {string} is edited and reloaded {int} times", async (world: EndToEndWorld, pairs: string, count: number) => {
  const targets = names(pairs).map((pair) => pair.split("=") as [string, string]);
  for (let round = 1; round <= count; round += 1) {
    for (const [id, file] of targets) {
      const current = readFileSync(world.path(file), "utf8");
      world.write(file, current.replace(/const VERSION = "[^"]*";/, `const VERSION = "swap${round}";`));
      const result = await world.live.reload(id);
      // the file watcher may have applied this very edit a moment before: either way it is one swap, never a failure
      expect(["applied", "unchanged"]).toContain(result.status);
    }
  }
});

steps.step("the kernel counted at least {int} swaps and swept at least {int} times by itself", (world: EndToEndWorld, swaps: number, sweeps: number) => {
  expect(world.snapshot().reload.swaps).toBeGreaterThanOrEqual(swaps);
  expect(world.snapshot().reload.sweeps).toBeGreaterThanOrEqual(sweeps);
});

steps.step("I sweep", async (world: EndToEndWorld) => {
  await world.live.sweep();
});

steps.step("the memory is noted", async (world: EndToEndWorld) => {
  await world.live.sweep();
  world.rssBaseline = process.memoryUsage().rss;
});

steps.step("the bundle folder holds one bundle per plugin mounted from a file", (world: EndToEndWorld) => {
  const files = readdirSync(world.path("cache")).filter((name) => name.endsWith(".cjs"));
  const rows = world.snapshot().plugins.filter((one) => one.via === "reloader");
  expect(files.length).toBe(rows.length);
  expect(world.snapshot().reload.bundles).toBe(rows.length);
});

steps.step("the memory has grown by less than {int} MB since it was noted", (world: EndToEndWorld, megabytes: number) => {
  Bun.gc(true);
  const grown = (process.memoryUsage().rss - world.rssBaseline) / 1e6;
  expect(grown).toBeLessThan(megabytes);
});

steps.step("the snapshot advises a recycle mentioning {string}", (world: EndToEndWorld, text: string) => {
  expect(world.snapshot().reload.needsRecycle).toBe(true);
  expect(world.snapshot().reload.recycleAdvice ?? "").toContain(text);
});

steps.step("the snapshot advises no recycle", (world: EndToEndWorld) => {
  expect(world.snapshot().reload.needsRecycle).toBe(false);
});

// --- the plugins file ---

steps.step("within {int} seconds the plugins file is applied", async (world: EndToEndWorld, seconds: number) => {
  await world.eventually("the plugins file to be synced", () => String(world.configOutcomes.length > world.syncMark), "true", seconds);
});

steps.step("I wait {int} milliseconds", async (_world: EndToEndWorld, ms: number) => {
  await sleep(ms);
});

function rewritePluginsFile(world: EndToEndWorld, change: (rows: Record<string, unknown>[]) => Record<string, unknown>[]): void {
  const file = world.path("plugins.yaml");
  const parsed = Bun.YAML.parse(readFileSync(file, "utf8")) as { plugins: Record<string, unknown>[] };
  world.syncMark = world.configOutcomes.length;
  // JSON is YAML
  writeFileSync(file, JSON.stringify({ plugins: change(parsed.plugins) }, null, 2));
}

steps.step("the plugins file drops the rows {string}", (world: EndToEndWorld, list: string) => {
  const gone = new Set(names(list));
  rewritePluginsFile(world, (rows) => rows.filter((row) => !gone.has(String(row["id"]))));
});

steps.step("the plugins file gains the row {string} from {string} with the options {string}", (world: EndToEndWorld, id: string, module: string, options: string) => {
  rewritePluginsFile(world, (rows) => [...rows, { id, module: world.fill(module), options: JSON.parse(world.fill(options)) as unknown }]);
});

steps.step("the plugins file sets the options of {string} to {string}", (world: EndToEndWorld, id: string, options: string) => {
  rewritePluginsFile(world, (rows) => rows.map((row) => (row["id"] === id ? { ...row, options: JSON.parse(world.fill(options)) as unknown } : row)));
});

steps.step("the plugins file is overwritten with:", (world: EndToEndWorld, text: string) => {
  world.syncMark = world.configOutcomes.length;
  world.write("plugins.yaml", text);
});

steps.step("the plugins file was refused with an error mentioning {string}", (world: EndToEndWorld, text: string) => {
  expect(world.snapshot().configError ?? "").toContain(text);
  expect(world.configOutcomes.at(-1)?.error ?? "").toContain(text);
});

steps.step("the plugins file is accepted", (world: EndToEndWorld) => {
  expect(world.snapshot().configError).toBeUndefined();
  expect(world.configOutcomes.at(-1)?.error).toBeUndefined();
});

// --- the follower plugin (registry hook) ---

steps.step("the follower saw {string}", (world: EndToEndWorld, text: string) => {
  expect(world.log).toContain(text);
});

steps.step("the follower saw nothing new after {string}", (world: EndToEndWorld, text: string) => {
  expect(world.log.at(-1)).toBe(text);
});

steps.step("the log is cleared", (world: EndToEndWorld) => {
  world.log.length = 0;
});

steps.step("the log lists {string}", (world: EndToEndWorld, list: string) => {
  expect(world.log).toEqual(names(list));
});
