import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { buildUiModule } from "./Build.ts";
import { sdkHint } from "./Members.ts";
import { UI_MODULE_PROBLEM_PREFIX, UI_MODULE_SOURCE_ENTRIES } from "./Template.ts";

/**
 * `bun BuildCli.ts <plugin folder>`: build the module into `module.js` (and `module.css`) in that folder, then typecheck its sources against the SDK.
 * Runs in a child process of the tools (never inside the compiled sidecar). Every problem is a line `problem: <sentence>`; the exit code is 1 when there is one.
 */
const sdkRoot = resolve(import.meta.dir, "..");

const problem = (message: string): void => {
  for (const line of message.split(/\r?\n/).filter((text) => text.trim() !== "")) {
    console.log(`${UI_MODULE_PROBLEM_PREFIX}${line}`);
  }
};

/** A tsconfig in a temporary folder: strict, JSX, and `@agent-harness/ui-sdk` (and React's types) mapped to the SDK. */
function writeTsconfig(folder: string, dir: string): string {
  const react = join(sdkRoot, "node_modules", "@types", "react");
  const paths: Record<string, string[]> = { "@agent-harness/ui-sdk": [join(sdkRoot, "src", "index.ts")] };
  if (existsSync(react)) {
    paths["react"] = [join(react, "index.d.ts")];
    paths["react/jsx-runtime"] = [join(react, "jsx-runtime.d.ts")];
  }
  const path = join(dir, "tsconfig.json");
  writeFileSync(
    path,
    JSON.stringify({
      compilerOptions: { target: "ES2022", module: "ESNext", moduleResolution: "Bundler", jsx: "react-jsx", strict: true, noEmit: true, skipLibCheck: true, types: [], paths },
      include: [join(folder, "src").replace(/\\/g, "/")],
    }),
  );
  return path;
}

async function typecheck(folder: string): Promise<string[]> {
  const dir = mkdtempSync(join(tmpdir(), "agh-ui-tsc-"));
  try {
    const config = writeTsconfig(folder, dir);
    const child = Bun.spawn(["bun", "x", "tsc", "--noEmit", "--pretty", "false", "-p", config], { cwd: sdkRoot, stdout: "pipe", stderr: "pipe" });
    const [out] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    return out.split(/\r?\n/).filter((line) => /error TS\d+/.test(line));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function main(): Promise<number> {
  const folder = resolve(process.argv[2] ?? "");
  const entry = UI_MODULE_SOURCE_ENTRIES.map((file) => join(folder, file)).find((path) => existsSync(path));
  if (entry === undefined) {
    problem(`no module source: expected ${UI_MODULE_SOURCE_ENTRIES.join(" or ")} in the plugin folder`);
    return 1;
  }
  let failed = false;
  const built = await buildUiModule({ entry, outDir: folder });
  if (!built.ok) {
    failed = true;
    built.problems.forEach(problem);
  }
  const errors = await typecheck(folder);
  for (const line of errors) {
    failed = true;
    problem(`typecheck ${line}`);
    const hint = sdkHint(line);
    if (hint !== null) {
      problem(`typecheck hint: ${hint}`);
    }
  }
  return failed ? 1 : 0;
}

process.exit(await main());
