import { expect, test } from "bun:test";
import { join } from "node:path";

test("the public browser input entry bundles only pure file/ID primitives and Zod", async () => {
  const loaded = new Set<string>();
  const result = await Bun.build({ entrypoints: [join(import.meta.dir, "../../packages/core/src/BrowserInput.ts")], target: "browser", plugins: [{ name: "browser-input-closure", setup(build) { build.onLoad({ filter: /.*/ }, ({ path }) => { loaded.add(path.replaceAll("\\", "/")); return undefined; }); } }] });
  expect(result.success).toBe(true);
  const core = [...loaded].filter((path) => path.includes("/packages/core/src/")).map((path) => path.split("/packages/core/src/")[1]).sort();
  expect(core).toEqual(["Base.ts", "BrowserInput.ts", "Ids.ts", "Media.ts", "ai/Kinds.ts", "generation/Settings.ts", "models/Capabilities.ts", "reasoning/Effort.ts"]);
  expect([...loaded].filter((path) => !path.includes("/packages/core/src/") && !path.includes("/node_modules/zod/"))).toEqual([]);
});
