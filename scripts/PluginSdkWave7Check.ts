import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { HARNESS_NAME } from "@agent-harness/core/Identity";
import ts from "typescript-ast";
import { sdkDeclarations } from "./PluginSdkDeclarations";
import { resolveSdkRoot, resolveWorkspacePackageRoot } from "./PluginSdkPaths";

const ROOT = resolve(import.meta.dir, "..");
export const WAVE7_PACKAGES = ["capability-sample", "notes-data", "code-review"] as const;

/** Resolve one Wave 7 plugin source, preferring an explicitly installed package before the workspace identity. */
export function resolveWave7PluginSource(name: string, dependencies = resolve("node_modules"), root = ROOT): string {
  const packageName = "@agent-harness/plugin-" + name;
  const installed = resolve(dependencies, packageName, "src");
  if (existsSync(installed)) return installed;
  const workspace = resolveWorkspacePackageRoot(packageName, root);
  if (!workspace.ok) throw new Error(workspace.problems.join("; "));
  return join(workspace.dir, "src");
}

/** Compile the Wave 7 consumer sources against the standalone declarations. */
export function verifyWave7(dependencies = resolve("node_modules")): readonly ts.Diagnostic[] {
  console.log("[wave7] generate isolated SDK declarations");
  const declarations = sdkDeclarations();
  if (new RegExp(`import\\(|from ["']@${HARNESS_NAME}/`).test(declarations)) throw new Error("private SDK declaration dependency");
  const sdkRoot = resolveSdkRoot("plugin", ROOT);
  const dir = join(sdkRoot, ".wave7-check");
  const sdk = resolve(dir, "index.d.ts");
  const sources = new Map<string, string>([[sdk, declarations]]);
  for (const name of WAVE7_PACKAGES) {
    const sourceDir = resolveWave7PluginSource(name, dependencies);
    const visit = (folder: string, relative = ""): void => {
      for (const entry of readdirSync(folder, { withFileTypes: true })) {
        const path = join(folder, entry.name), target = join(relative, entry.name);
        if (entry.isDirectory()) visit(path, target);
        else if (entry.name.endsWith(".ts")) sources.set(resolve(dir, name, target), readFileSync(path, "utf8"));
      }
    };
    visit(sourceDir);
  }
  sources.set(resolve(dir, "contract.ts"), `
import { configurePluginDataAccess, dataOf } from "@agent-harness/plugin-sdk";
import type { Context, PluginCollection, PluginDataAccessor, PluginScope } from "@agent-harness/plugin-sdk";
declare const host: PluginDataAccessor;
declare const ctx: Context;
configurePluginDataAccess(host);
const scope: PluginScope = { kind: "session", id: "s" };
const data = dataOf(ctx);
declare const collection: PluginCollection;
collection.update("id", {}, { scope, expectedVersion: 1 });
// @ts-expect-error write scope is mandatory
collection.create({});
// @ts-expect-error host accessor must return the structural data contract
configurePluginDataAccess(() => ({}));
// @ts-expect-error record version is numeric
collection.update("id", {}, { scope, expectedVersion: "1" });
`);
  const paths: Record<string, string[]> = { "@agent-harness/plugin-sdk": [sdk], "*": [resolve(dependencies, "*")] };
  const react = [join(sdkRoot, "node_modules/@types/react/index.d.ts"), resolve(dependencies, "@types/react/index.d.ts"), resolve("node_modules/@types/react/index.d.ts")].find(existsSync);
  if (react !== undefined) paths["react"] = [react];
  const options: ts.CompilerOptions = {
    noEmit: true, strict: true, skipLibCheck: false, target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.Preserve, moduleResolution: ts.ModuleResolutionKind.Bundler,
    types: ["bun"], typeRoots: [resolve(dependencies, "@types")], baseUrl: dir, paths,
  };
  const host = ts.createCompilerHost(options);
  const fileExists = host.fileExists.bind(host), readFile = host.readFile.bind(host);
  const directoryExists = host.directoryExists?.bind(host);
  host.directoryExists = path => resolve(path).startsWith(dir) || directoryExists?.(path) === true;
  host.fileExists = file => sources.has(resolve(file)) || fileExists(file);
  host.readFile = file => sources.get(resolve(file)) ?? readFile(file);
  host.getSourceFile = (file, version) => {
    const text = host.readFile(file);
    return text === undefined ? undefined : ts.createSourceFile(file, text, version, true);
  };
  console.log("[wave7] compile all three unchanged consumers and negative type cases");
  return ts.getPreEmitDiagnostics(ts.createProgram([...sources.keys()], options, host));
}

if (import.meta.main) {
  const errors = verifyWave7(resolve(process.argv[2] ?? "node_modules"));
  if (errors.length) {
    console.error(ts.formatDiagnosticsWithColorAndContext(errors, { getCurrentDirectory: () => process.cwd(), getCanonicalFileName: file => file, getNewLine: () => "\n" }));
    process.exit(1);
  }
  console.log("[wave7] isolated declarations and unchanged consumers passed");
}
