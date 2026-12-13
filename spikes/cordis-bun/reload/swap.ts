import { Context } from "@deepseek-ai/cordis";
import Loader from "@deepseek-ai/cordis-plugin-loader";
import { readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const dir = import.meta.dir;
const g = globalThis as any;
const root = new Context();
await root.plugin(Loader, { baseUrl: import.meta.url });
const loader = (root as any).loader;
// Each reload builds a new plugin.build.<n>.js (a new path, so the import is not cached): keep the latest, remove the rest.
const builds = () => readdirSync(dir).filter((name) => /^plugin\.build\.\d+\.js$/.test(name));
const depFile = join(dir, "lib/dep.ts");
const depOriginal = readFileSync(depFile, "utf8");
async function build(v: number): Promise<string> {
  const result = await Bun.build({ entrypoints: [join(dir, "plugin.ts")], target: "bun", format: "esm", external: ["@deepseek-ai/cordis", "@harness/kernel"] });
  const keep = `plugin.build.${v}.js`;
  for (const name of builds()) {
    if (name !== keep) rmSync(join(dir, name), { force: true });
  }
  writeFileSync(join(dir, keep), await result.outputs[0]!.text());
  return `./plugin.build.${v}.js`;
}
const set = (v: number) => writeFileSync(depFile, `export const DEP = "dep-v${v}";\n`);
const last = () => JSON.stringify(g.__log?.at(-1)) + `  (applies so far: ${g.__log?.length})`;

set(1);
let id = await loader.create({ id: "p", name: await build(1), config: {} });
await loader.await();
console.log("1 loaded:                 ", last());

// A: update the entry's name, then wait a while
set(2);
loader.update("p", { name: await build(2), config: {} });
await loader.await();
await Bun.sleep(300);
console.log("A update(name), waited:   ", last());

// B: remove the entry and create a new one under the same id (what DeepSeek's HMR does: delete, then register)
set(3);
loader.remove("p");
await loader.await();
await loader.create({ id: "p", name: await build(3), config: {} });
await loader.await();
await Bun.sleep(100);
console.log("B remove + create:        ", last());

// C: 50 swaps with remove + create, memory
const before = process.memoryUsage().rss;
for (let v = 4; v < 54; v += 1) {
  set(v);
  loader.remove("p");
  await loader.await();
  await loader.create({ id: "p", name: await build(v), config: {} });
  await loader.await();
}
Bun.gc(true);
const after = process.memoryUsage().rss;
console.log("C 50 remove+create swaps:  ", last(), `| rss ${(before / 1e6).toFixed(0)} -> ${(after / 1e6).toFixed(0)} MB`);
await root.fiber.dispose();
for (const name of builds()) rmSync(join(dir, name), { force: true });
writeFileSync(depFile, depOriginal);
