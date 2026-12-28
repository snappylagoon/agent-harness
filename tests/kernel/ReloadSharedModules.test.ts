import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Context } from "@deepseek-ai/cordis";

import { Reloader, buildPlugin, configureSharedModules } from "@agent-harness/kernel/reload/index";

const project = mkdtempSync(join(tmpdir(), "reload-shared-modules-"));
const cacheDir = join(project, "cache");

type SharedFixture = { readonly shared: string; readonly helper: string };

function fixtureOf(value: unknown): SharedFixture | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  if (!("shared" in value) || typeof value.shared !== "string") return undefined;
  if (!("helper" in value) || typeof value.helper !== "string") return undefined;
  return { shared: value.shared, helper: value.helper };
}

beforeEach(() => configureSharedModules([]));
afterAll(() => rmSync(project, { recursive: true, force: true }));

describe("a bundled plugin's relative imports", () => {
  test("share an explicitly configured host singleton module instead of bundling a second copy", async () => {
    const dir = join(project, "singleton");
    mkdirSync(dir, { recursive: true });
    const shared = join(dir, "Shared.ts");
    const entry = join(dir, "Entry.ts");
    writeFileSync(shared, 'let value = "unconfigured";\nexport function configure(next: string) { value = next; }\nexport function read() { return value; }\n');
    writeFileSync(entry, 'import { read } from "./Shared";\nexport const seen = read();\nexport default { name: "probe", apply() {} };\n');
    const host = (await import(pathToFileURL(shared).href)) as { configure(next: string): void };
    host.configure("host");
    configureSharedModules([shared]);
    const first = await buildPlugin({ id: "probe", entry, cacheDir, external: [] });
    expect(first.exports.seen).toBe("host");
    writeFileSync(entry, 'import { read } from "./Shared";\nexport const seen = read() + "!";\nexport default { name: "probe", apply() {} };\n');
    const reloaded = await buildPlugin({ id: "probe", entry, cacheDir, external: [] });
    expect(reloaded.exports.seen).toBe("host!");
  });

  test("reload and watch edits to an ordinary preloaded helper while host bindings stay shared", async () => {
    const dir = join(project, "plugin");
    mkdirSync(dir, { recursive: true });
    const shared = join(dir, "Shared.ts");
    const helper = join(dir, "Helper.ts");
    const entry = join(dir, "Entry.ts");
    const key = `__reload_shared_${Date.now()}`;
    writeFileSync(shared, 'let value = "unconfigured";\nexport function configure(next: string) { value = next; }\nexport function read() { return value; }\n');
    writeFileSync(helper, 'export const value = "one";\n');
    writeFileSync(
      entry,
      `import { read } from "./Shared";\nimport { value } from "./Helper";\nexport default { name: "probe", apply() { (globalThis as Record<string, unknown>)[${JSON.stringify(key)}] = { shared: read(), helper: value }; } };\n`,
    );
    const host = (await import(pathToFileURL(shared).href)) as { configure(next: string): void };
    host.configure("host");
    const preloaded = (await import(pathToFileURL(helper).href)) as { value: string };
    expect(preloaded.value).toBe("one");
    configureSharedModules([shared]);
    const ctx = new Context();
    const reloader = new Reloader(ctx, { cacheDir: join(project, "reload-cache"), debounceMs: 20 });
    try {
      const fixture = (): SharedFixture | undefined => fixtureOf(Reflect.get(globalThis, key));
      const added = await reloader.add({ id: "probe", entry });
      expect(added.status).toBe("applied");
      expect(fixture()).toEqual({ shared: "host", helper: "one" });
      reloader.watch();
      writeFileSync(helper, 'export const value = "two";\n');
      const until = Date.now() + 3000;
      while (fixture()?.helper !== "two") {
        if (Date.now() > until) {
          throw new Error(`the helper edit was not watched: ${JSON.stringify(fixture())}`);
        }
        await new Promise((done) => setTimeout(done, 20));
      }
      expect(fixture()).toEqual({ shared: "host", helper: "two" });
    } finally {
      await reloader.dispose();
      await ctx.fiber.dispose();
      Reflect.deleteProperty(globalThis, key);
    }
  }, 10_000);

  test("resolves configured shared module sources lazily and skips hosts without source", async () => {
    const dir = join(project, "lazy");
    mkdirSync(dir, { recursive: true });
    const shared = join(dir, "Shared.ts");
    const entry = join(dir, "Entry.ts");
    writeFileSync(shared, 'let value = "unconfigured";\nexport function configure(next: string) { value = next; }\nexport function read() { return value; }\n');
    writeFileSync(entry, 'import { read } from "./Shared";\nexport const seen = read();\nexport default { name: "lazy", apply() {} };\n');
    const host = (await import(pathToFileURL(shared).href)) as { configure(next: string): void };
    host.configure("host");
    let lookups = 0;
    configureSharedModules([() => { lookups += 1; return shared; }]);
    expect(lookups).toBe(0);
    const sharedBundle = await buildPlugin({ id: "lazy", entry, cacheDir, external: [] });
    expect(lookups).toBeGreaterThan(0);
    expect(sharedBundle.exports.seen).toBe("host");
    configureSharedModules([() => undefined]);
    const bundled = await buildPlugin({ id: "lazy-missing", entry, cacheDir, external: [] });
    expect(bundled.exports.seen).toBe("unconfigured");
  });
});
