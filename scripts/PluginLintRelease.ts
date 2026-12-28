import { mkdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

import { resolveWorkspacePackageRoot } from "./PluginSdkPaths";

const ROOT = resolve(import.meta.dir, "..");

/** Stable manifest identity of the standalone plugin linter, independent of its workspace folder. */
export const LINT_NAME = "@agent-harness/plugin-lint";
export const LINT_OUT = "dist/plugin-lint";

/** Resolve the linter package root by manifest identity so it works under packages/ or tooling/. */
export function lintRoot(root: string = ROOT): string {
  const resolution = resolveWorkspacePackageRoot(LINT_NAME, root);
  if (!resolution.ok) {
    throw new Error(resolution.problems.map((problem) => problem.replace("SDK package", "workspace package")).join("; "));
  }
  return resolution.dir;
}

export function lintEntryFile(root: string = ROOT): string {
  return join(lintRoot(root), "src", "Cli.ts");
}

export const LINT_ENTRY = relative(ROOT, lintEntryFile()).replaceAll("\\", "/");

function lintPackage(root: string): { name: string; version: string } {
  return JSON.parse(readFileSync(join(lintRoot(root), "package.json"), "utf8")) as { name: string; version: string };
}

/** The package manifest written beside the bundled linter CLI. */
export function lintPackageManifest(root: string = ROOT): string {
  const { name, version } = lintPackage(root);
  return JSON.stringify({ name, version, type: "module", bin: "./index.js" }, null, 2);
}

export async function runRelease(root: string = ROOT, log: (message: string) => void = console.log): Promise<void> {
  const { name, version } = lintPackage(root);
  const out = join(root, LINT_OUT);
  const build = await Bun.build({
    entrypoints: [lintEntryFile(root)],
    target: "bun", format: "esm", minify: true,
  });
  if (!build.success || build.outputs.length !== 1) throw new AggregateError(build.logs, "Checker build failed");
  mkdirSync(out, { recursive: true });
  await Bun.write(join(out, "index.js"), build.outputs[0]!);
  await Bun.write(join(out, "package.json"), lintPackageManifest(root));
  log(`${name} ${version} ${out}`);
}

if (import.meta.main) await runRelease();
