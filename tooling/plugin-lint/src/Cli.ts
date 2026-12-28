import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { baseline, changes, format } from "./Baseline";
import { lintEngine } from "./Engine";
import { lintManifest } from "./Manifest";
import { lintPlugin } from "./Plugin";

const { positionals, values } = parseArgs({
  args: process.argv.slice(2), allowPositionals: true,
  options: {
    "host-version": { type: "string" },
    "sdk-version": { type: "string" },
    strict: { type: "boolean" },
  },
});
const [mode, dir] = positionals;
const host = values["host-version"];
const sdk = values["sdk-version"];
const strict = values.strict === true;
if (
  positionals.length !== 2
  || !dir
  || !(mode === "engine" || mode === "architecture" || (mode === "plugin" && host && sdk))
) {
  throw Error("Use engine <root>, architecture <root> [--strict] or plugin <root> --host-version <version> --sdk-version <version>");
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

if (mode === "architecture") {
  // Loaded only for the architecture report so engine and plugin modes keep
  // working while the additive policy modules are developed separately.
  const { compareArchitectureDiagnostics, lintArchitecture } = await import("./Architecture");
  const findings = [...lintArchitecture(root)].sort(compareArchitectureDiagnostics);
  for (const finding of findings) console.log(format(finding));
  const files = new Set(findings.map((finding) => finding.file)).size;
  const label = strict ? "strict" : "report-only";
  console.log(`architecture: ${findings.length} finding(s) in ${files} file(s) (${label})`);
  if (strict && findings.length > 0) process.exitCode = 1;
} else {
  const errors = check();
  for (const error of errors) console.error(error);
  if (errors.length) process.exitCode = 1;
  else console.log(mode + " lint passed");
}
