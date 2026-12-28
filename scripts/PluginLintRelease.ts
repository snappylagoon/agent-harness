import { join } from "node:path";
import { mkdirSync } from "node:fs";
import { name, version } from "../packages/plugin-lint/package.json";

const out = join(import.meta.dir, "../dist/plugin-lint");
const build = await Bun.build({
  entrypoints: [join(import.meta.dir, "../packages/plugin-lint/src/Cli.ts")],
  target: "bun", format: "esm", minify: true,
});
if (!build.success || build.outputs.length !== 1) throw new AggregateError(build.logs, "Checker build failed");
mkdirSync(out, { recursive: true });
await Bun.write(join(out, "index.js"), build.outputs[0]!);
await Bun.write(join(out, "package.json"), JSON.stringify({ name, version, type: "module", bin: "./index.js" }, null, 2));
console.log(name, version, out);
