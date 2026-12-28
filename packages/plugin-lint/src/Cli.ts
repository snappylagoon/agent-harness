import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { lintPlugin, lintEngine, lintManifest } from "./index";
import { baseline, changes, format } from "./Baseline";

const { positionals, values } = parseArgs({
  args: process.argv.slice(2), allowPositionals: true,
  options: { "host-version": { type: "string" }, "sdk-version": { type: "string" } },
});
const [mode, dir] = positionals;
const host = values["host-version"];
const sdk = values["sdk-version"];
if (positionals.length !== 2 || !dir || !(mode === "engine" || (mode === "plugin" && host && sdk))) {
  throw Error("Use engine <root> or plugin <root> --host-version <version> --sdk-version <version>");
}
const root = resolve(dir);
function check(): string[] {
  if (mode === "engine") {
    process.env.LINT_PROGRESS = "1";
    const recorded = baseline(root);
    const errors = changes(lintEngine(root), recorded);
    if (!errors.length) console.log(recorded.length + " recorded legacy violations, no changes");
    return errors;
  }
  return [...lintManifest(root, host!, sdk!), ...lintPlugin(root)].map(format);
}
const errors = check();
for (const error of errors) console.error(error);
if (errors.length) process.exitCode = 1;
else console.log(mode + " lint passed");
