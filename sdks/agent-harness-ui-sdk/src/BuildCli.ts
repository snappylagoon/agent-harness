import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { buildUiModule } from "./Build.ts";
import { sdkHint } from "./Members.ts";
import { UI_MODULE_PROBLEM_PREFIX, UI_MODULE_SOURCE_ENTRIES, UI_SDK_DIR_ENV } from "./Template.ts";

const defaultSdkRoot = resolve(import.meta.dir, "..");

export const UI_BUN_ENV = "AGENT_HARNESS_BUN";

export function resolveUiBunExecutable(env: Readonly<Record<string, string | undefined>> = process.env): string {
  const override = env[UI_BUN_ENV]?.trim();
  if (override !== undefined && override !== "" && existsSync(override)) {
    return override;
  }
  if (typeof process.versions.bun === "string" && process.execPath !== "" && /(?:^|[\\/])bun(?:\.exe)?$/i.test(process.execPath)) {
    return process.execPath;
  }
  return "bun";
}

function reactTypesDir(sdkRoot: string): string | undefined {
  for (const candidate of [join(sdkRoot, "node_modules", "@types", "react"), join(sdkRoot, "..", "..", "node_modules", "@types", "react")]) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

function writeTsconfig(folder: string, dir: string, sdkRoot: string): string {
  const react = reactTypesDir(sdkRoot);
  const paths: Record<string, string[]> = { "@agent-harness/ui-sdk": [join(sdkRoot, "src", "index.ts")] };
  if (react !== undefined) {
    paths["react"] = [join(react, "index.d.ts")];
    paths["react/jsx-runtime"] = [join(react, "jsx-runtime.d.ts")];
  }
  const ambient = join(dir, "ambient.d.ts");
  writeFileSync(ambient, 'declare module "*.css" {}\n');
  const path = join(dir, "tsconfig.json");
  writeFileSync(
    path,
    JSON.stringify({
      compilerOptions: { target: "ES2022", module: "ESNext", moduleResolution: "Bundler", jsx: "react-jsx", strict: true, noEmit: true, skipLibCheck: true, types: [], paths },
      include: [ambient.replace(/\\/g, "/"), join(folder, "src").replace(/\\/g, "/")],
    }),
  );
  return path;
}

async function typecheck(folder: string, sdkRoot: string, bun: string): Promise<string[]> {
  const dir = mkdtempSync(join(tmpdir(), "agh-ui-tsc-"));
  try {
    const config = writeTsconfig(folder, dir, sdkRoot);
    const child = Bun.spawn([bun, "x", "tsc", "--noEmit", "--pretty", "false", "-p", config], { cwd: sdkRoot, stdout: "pipe", stderr: "pipe", windowsHide: true });
    const [out] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    return out.split(/\r?\n/).filter((line) => /error TS\d+/.test(line));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export async function buildAndTypecheckUiModule(folder: string, options: { readonly bun?: string } = {}): Promise<string[]> {
  const root = resolve(folder);
  const entry = UI_MODULE_SOURCE_ENTRIES.map((file) => join(root, file)).find((path) => existsSync(path));
  if (entry === undefined) {
    return [`no module source: expected ${UI_MODULE_SOURCE_ENTRIES.join(" or ")} in the plugin folder`];
  }
  const problems: string[] = [];
  const push = (message: string): void => {
    for (const line of message.split(/\r?\n/).filter((text) => text.trim() !== "")) {
      problems.push(line);
    }
  };
  const built = await buildUiModule({ entry, outDir: root });
  if (!built.ok) {
    built.problems.forEach(push);
  }
  const sdkRoot = resolve(process.env[UI_SDK_DIR_ENV] ?? defaultSdkRoot);
  const errors = await typecheck(root, sdkRoot, options.bun ?? resolveUiBunExecutable());
  for (const line of errors) {
    push(`typecheck ${line}`);
    const hint = sdkHint(line);
    if (hint !== null) {
      push(`typecheck hint: ${hint}`);
    }
  }
  return problems;
}

if (import.meta.main) {
  const problems = await buildAndTypecheckUiModule(process.argv[2] ?? "");
  for (const line of problems) {
    console.log(`${UI_MODULE_PROBLEM_PREFIX}${line}`);
  }
  process.exit(problems.length > 0 ? 1 : 0);
}
