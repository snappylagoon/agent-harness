import { Context } from "@deepseek-ai/cordis";
import { expect } from "bun:test";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Reloader } from "@agent-harness/kernel/reload/index";
import type { ReloadResult } from "@agent-harness/kernel/reload/index";
import { StepRegistry } from "../Gherkin";
import { removeWorkDir } from "../RemoveWorkDir";
import { newWorkDir } from "../WorkDirs";

type Fault = "none" | "syntax error" | "throws on load" | "throws in apply";

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

/** One scenario's sandbox: a Cordis context, a reloader, and a project folder of plugin sources the scenario edits. */
export class ReloadWorld {
  /** Inside the repository, so that bare imports (Cordis) resolve from the plugin sources as they do for real plugins. */
  readonly dir = newWorkDir(import.meta.dir);
  readonly ctx = new Context();
  readonly results: ReloadResult[] = [];
  last: ReloadResult | undefined;
  maxSwaps = 500;
  reloader!: Reloader;
  hostShared: unknown;
  seen: string[] = [];
  applied = 0;
  disposed = 0;
  heavyVersion = 0;
  baseline = 0;
  greeting = "hello";
  punct = "!";
  fault: Fault = "none";
  clock = { ticks: 0, pings: 0 };

  constructor() {
    mkdirSync(join(this.dir, "node_modules/@harness/kernel"), { recursive: true });
    writeFileSync(join(this.dir, "node_modules/@harness/kernel/package.json"), JSON.stringify({ name: "@harness/kernel", type: "module", main: "index.ts" }));
    writeFileSync(join(this.dir, "node_modules/@harness/kernel/index.ts"), "export class Shared { tag = 'shared'; }\nexport const shared = new Shared();\n");
    (globalThis as Record<string, unknown>)["__reloadClock"] = this.clock;
    (globalThis as Record<string, unknown>)["__reloadHeavy"] = (version: number) => {
      this.heavyVersion = version;
    };
  }

  path(relative: string): string {
    return join(this.dir, relative);
  }

  write(relative: string, text: string): void {
    mkdirSync(join(this.path(relative), ".."), { recursive: true });
    writeFileSync(this.path(relative), text);
  }

  writeGreeter(): void {
    const fault = {
      none: "",
      "syntax error": "export default class {{{ ;",
      "throws on load": "throw new Error('boom on load');",
      "throws in apply": "",
    }[this.fault];
    this.write(
      "greeter/index.ts",
      `import { Service } from "@deepseek-ai/cordis";
import { shared } from "@harness/kernel";
import { punct } from "./lib/punct";
${fault}
const GREETING = ${JSON.stringify(this.greeting)};
export default class Greeter extends Service {
  constructor(ctx: any) {
    super(ctx, "greeter");
    ${this.fault === "throws in apply" ? "throw new Error('boom in apply');" : ""}
  }
  greet(name: string) { return GREETING + " " + name + punct; }
  identity() { return shared; }
}
`,
    );
    this.write("greeter/lib/punct.ts", `export const punct = ${JSON.stringify(this.punct)};\n`);
  }

  says(name: string): string {
    return (this.ctx as unknown as { greeter?: { greet(name: string): string } }).greeter?.greet(name) ?? "(no greeter)";
  }

  swapped(id: string): number {
    // the first "applied" of a plugin is its mount, the rest are swaps
    return Math.max(0, this.results.filter((result) => result.id === id && result.status === "applied").length - 1);
  }

  async waitFor(what: string, check: () => boolean, ms: number): Promise<void> {
    const until = Date.now() + ms;
    while (!check()) {
      if (Date.now() > until) {
        throw new Error(`timed out after ${ms} ms waiting for ${what}`);
      }
      await sleep(20);
    }
  }

  async start(): Promise<void> {
    const options = { cacheDir: this.path("cache"), debounceMs: 30, onResult: (result: ReloadResult) => void this.results.push(result) };
    Object.defineProperty(options, "maxSwapsBeforeRecycle", { get: () => this.maxSwaps, enumerable: true });
    Object.defineProperty(options, "onRecycle", { value: () => void (this.recycled = true), enumerable: true });
    this.reloader = new Reloader(this.ctx, options);
    this.hostShared = ((await import(join(this.dir, "node_modules/@harness/kernel/index.ts"))) as { shared: unknown }).shared;
  }

  recycled = false;

  async disposeAsync(): Promise<void> {
    // the folder goes even when a dispose fails
    try {
      await this.reloader?.dispose();
      await this.ctx.fiber.dispose();
    } finally {
      delete (globalThis as Record<string, unknown>)["__reloadClock"];
      delete (globalThis as Record<string, unknown>)["__reloadHeavy"];
      await removeWorkDir(this.dir);
    }
  }

  heavySource(version: number): string {
    const functions = Array.from(
      { length: 120 },
      (_, i) => `export function f${i}(a: number) { const t = [${i}, a, "${"x".repeat(60)}"]; return t.map((x) => String(x) + ${version}).join("-"); }`,
    ).join("\n");
    const table = JSON.stringify(Array.from({ length: 800 }, (_, i) => ({ i, name: `row${i}_${version}` })));
    return `${functions}\nexport const TABLE = ${table};\nexport function apply() { (globalThis as any).__reloadHeavy(${version}); }\n`;
  }
}

export const reloadSteps = new StepRegistry<ReloadWorld>();
const steps = reloadSteps;

steps.step("a reloader watching the plugin {string} that greets with {string}", async (world: ReloadWorld, id: string, greeting: string) => {
  world.greeting = greeting;
  world.writeGreeter();
  await world.start();
  const result = await world.reloader.add({ id, entry: world.path("greeter/index.ts") });
  expect(result.error).toBeUndefined();
  expect(result.status).toBe("applied");
  world.reloader.watch();
});

steps.step("a consumer of the {string} service", async (world: ReloadWorld, service: string) => {
  const consumer = Object.assign(
    (ctx: Context) => {
      world.applied += 1;
      world.seen.push((ctx as unknown as Record<string, { greet(name: string): string }>)[service]!.greet("Ada"));
      ctx.effect(() => () => void (world.disposed += 1));
    },
    { inject: [service] },
  );
  Object.defineProperty(consumer, "name", { value: "consumer" });
  await world.ctx.plugin(consumer);
});

steps.step("a second, independent plugin {string}", async (world: ReloadWorld, id: string) => {
  world.write(
    `${id}/index.ts`,
    `export const name = ${JSON.stringify(id)};
export function apply(ctx: any) {
  const clock = (globalThis as any).__reloadClock;
  ctx.on("test/ping", () => { clock.pings += 1; });
  ctx.effect(() => { const timer = setInterval(() => { clock.ticks += 1; }, 10); return () => clearInterval(timer); });
}
`,
  );
  const result = await world.reloader.add({ id, entry: world.path(`${id}/index.ts`) });
  expect(result.status).toBe("applied");
});

steps.step("the greeter says {string}", (world: ReloadWorld, text: string) => {
  expect(world.says("Ada")).toBe(text);
});

steps.step("within {int} seconds the greeter says {string}", async (world: ReloadWorld, seconds: number, text: string) => {
  await world.waitFor(`the greeter to say ${text} (it says ${world.says("Ada")}; reloads: ${JSON.stringify(world.results.slice(1))})`, () => world.says("Ada") === text, seconds * 1000);
});

steps.step("the greeter's source is edited to greet with {string}", (world: ReloadWorld, greeting: string) => {
  world.greeting = greeting;
  world.fault = "none";
  world.writeGreeter();
});

steps.step("the greeter's source is edited to be broken: {}", (world: ReloadWorld, fault: string) => {
  world.fault = fault as Fault;
  world.writeGreeter();
});

steps.step("the greeter's dependency {string} is edited to end with {string}", (world: ReloadWorld, file: string, punct: string) => {
  world.punct = punct;
  world.write(`greeter/${file}`, `export const punct = ${JSON.stringify(punct)};\n`);
});

steps.step("the reloader is told the greeter changed", async (world: ReloadWorld) => {
  world.reloader.unwatch();
  world.last = await world.reloader.reload("greeter");
});

steps.step("the reload is reported {string} at the {string} stage with an error", (world: ReloadWorld, status: string, stage: string) => {
  expect(world.last?.status).toBe(status as ReloadResult["status"]);
  expect(world.last?.stage).toBe(stage as NonNullable<ReloadResult["stage"]>);
  expect(world.last?.error?.length ?? 0).toBeGreaterThan(0);
});

steps.step("the reload is reported {string}", (world: ReloadWorld, status: string) => {
  expect(world.last?.status).toBe(status as ReloadResult["status"]);
});

steps.step("the plugin was swapped {int} time(s)", (world: ReloadWorld, count: number) => {
  expect(world.swapped("greeter")).toBe(count);
});

steps.step("the plugin {string} was swapped {int} time(s)", (world: ReloadWorld, id: string, count: number) => {
  expect(world.swapped(id)).toBe(count);
});

steps.step("the greeter's shared kernel object is the host's own, before and after", (world: ReloadWorld) => {
  const greeter = (world.ctx as unknown as { greeter: { identity(): unknown } }).greeter;
  expect(greeter.identity()).toBe(world.hostShared);
});

steps.step("the consumer has seen {string} and is live", (world: ReloadWorld, text: string) => {
  expect(world.seen.at(-1)).toBe(text);
  expect(world.applied - world.disposed).toBe(1);
});

steps.step("within {int} seconds the consumer has seen {string}", async (world: ReloadWorld, seconds: number, text: string) => {
  await world.waitFor(`the consumer to see ${text} (saw ${JSON.stringify(world.seen)})`, () => world.seen.at(-1) === text, seconds * 1000);
});

steps.step("the consumer was applied {int} times and disposed {int} time(s)", async (world: ReloadWorld, applied: number, disposed: number) => {
  await sleep(30);
  expect(world.applied).toBe(applied);
  expect(world.disposed).toBe(disposed);
});

steps.step("the consumer is live", (world: ReloadWorld) => {
  expect(world.applied - world.disposed).toBe(1);
  expect(world.seen.at(-1)).toBe("hello Ada!");
});

steps.step("the greeter is edited and reloaded {int} times", async (world: ReloadWorld, times: number) => {
  world.reloader.unwatch();
  for (let i = 1; i <= times; i += 1) {
    world.greeting = `v${i}`;
    world.writeGreeter();
    world.last = await world.reloader.reload("greeter");
    expect(world.last.status).toBe("applied");
  }
});

steps.step("the cache folder holds {int} bundle(s)", (world: ReloadWorld, count: number) => {
  const files = existsSync(world.path("cache")) ? readdirSync(world.path("cache")).filter((name) => name.endsWith(".cjs")) : [];
  expect(files.length).toBe(count);
});

steps.step("the reloader sweeps", async (world: ReloadWorld) => {
  const report = await world.reloader.sweep();
  expect(report.removedFiles).toBeGreaterThan(0);
});

steps.step("a heavy plugin {string}", async (world: ReloadWorld, id: string) => {
  world.write(`${id}/index.ts`, world.heavySource(0));
  const result = await world.reloader.add({ id, entry: world.path(`${id}/index.ts`) });
  expect(result.status).toBe("applied");
});

steps.step("the heavy plugin is reloaded {int} times with a sweep after each {int}", async (world: ReloadWorld, times: number, every: number) => {
  world.reloader.unwatch();
  for (let version = 1; version <= times; version += 1) {
    world.write("heavy/index.ts", world.heavySource(version));
    const result = await world.reloader.reload("heavy");
    expect(result.status).toBe("applied");
    if (version % every === 0) {
      const report = await world.reloader.sweep();
      if (version === every) {
        world.baseline = report.rssAfterMb;
      }
      world.last = { ...result, ms: report.rssAfterMb };
    }
  }
});

steps.step("the memory growth over the last {int} swaps is under {int} MB", (world: ReloadWorld, _swaps: number, bound: number) => {
  const growth = (world.last?.ms ?? 0) - world.baseline;
  process.stderr.write(`   memory: RSS ${world.baseline} MB after the first sweep, ${world.last?.ms} MB after the last: +${growth.toFixed(1)} MB\n`);
  expect(growth).toBeLessThan(bound);
});

steps.step("the heavy plugin runs the latest version", (world: ReloadWorld) => {
  expect(world.heavyVersion).toBe(60);
});

steps.step("the reloader advises a recycle after {int} swaps", (world: ReloadWorld, count: number) => {
  world.maxSwaps = count;
});

steps.step("a recycle was advised", (world: ReloadWorld) => {
  expect(world.reloader.needsRecycle).toBe(true);
  expect(world.recycled).toBe(true);
  expect(world.reloader.recycleAdvice).toMatch(/maxSwapsBeforeRecycle/);
});

steps.step("the clock is ticking and answers pings", async (world: ReloadWorld) => {
  await world.waitFor("the clock to tick", () => world.clock.ticks > 2, 2000);
  (world.ctx as unknown as { emit(name: string): void }).emit("test/ping");
  expect(world.clock.pings).toBe(1);
});

steps.step("the plugin {string} is removed", async (world: ReloadWorld, id: string) => {
  expect(await world.reloader.remove(id)).toBe(true);
});

steps.step("the clock no longer ticks or answers pings", async (world: ReloadWorld) => {
  const ticks = world.clock.ticks;
  await sleep(80);
  expect(world.clock.ticks).toBe(ticks);
  (world.ctx as unknown as { emit(name: string): void }).emit("test/ping");
  expect(world.clock.pings).toBe(1);
});

steps.step("the registry holds no entry for {string}", (world: ReloadWorld, id: string) => {
  expect(world.reloader.ids).not.toContain(id);
  const names = [...world.ctx.registry.values()].map((runtime) => (runtime as unknown as { name?: string }).name);
  expect(names).not.toContain(id);
  expect(world.ctx.registry.size).toBe(world.reloader.ids.length);
});
