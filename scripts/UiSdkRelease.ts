import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { join, resolve } from "node:path";
import ts from "typescript-ast";

import { isWithinDirectory, resolveSdkRoot } from "./PluginSdkPaths";

const ROOT = resolve(import.meta.dir, "..");

/** Stable manifest identity of the UI SDK, independent of its workspace folder. */
export const UI_SDK_NAME = "@agent-harness/ui-sdk";
export const UI_SDK_OUT = "dist/sdks/ui-sdk";

export type UiSdkReleaseEntry = {
  readonly key: string;
  readonly name: string;
  readonly source: string;
  readonly browserSafe: boolean;
};

/**
 * The explicit public entries of the UI SDK. The root and the author helpers are
 * browser-safe ESM; the build, declaration, template and member helpers run under Bun.
 */
export const UI_SDK_ENTRIES: readonly UiSdkReleaseEntry[] = [
  { key: ".", name: "index", source: "src/index.ts", browserSafe: true },
  { key: "./Build", name: "Build", source: "src/Build.ts", browserSafe: false },
  { key: "./BuildCli", name: "BuildCli", source: "src/BuildCli.ts", browserSafe: false },
  { key: "./Factory", name: "Factory", source: "src/Factory.ts", browserSafe: true },
  { key: "./Components", name: "Components", source: "src/Components.ts", browserSafe: true },
  { key: "./Declarations", name: "Declarations", source: "src/Declarations.ts", browserSafe: false },
  { key: "./Template", name: "Template", source: "src/Template.ts", browserSafe: false },
  { key: "./Members", name: "Members", source: "src/Members.ts", browserSafe: false },
];

/** React and its JSX runtimes stay the host's: the build reads their keys but never bundles a second copy. */
const REACT_EXTERNAL = ["react", "react/jsx-runtime", "react/jsx-dev-runtime"] as const;

const NODE_BUILTINS = new Set([...builtinModules, ...builtinModules.map((name) => `node:${name}`), "bun"]);

type UiSdkManifest = {
  readonly name: string;
  readonly version: string;
  readonly description?: string;
  readonly devDependencies?: Readonly<Record<string, string>>;
};

type BuildMetafile = { readonly inputs?: Readonly<Record<string, unknown>> };

function readManifest(sdkRoot: string): UiSdkManifest {
  const manifest = JSON.parse(readFileSync(join(sdkRoot, "package.json"), "utf8")) as Partial<UiSdkManifest>;
  if (manifest.name !== UI_SDK_NAME || typeof manifest.version !== "string") {
    throw new Error(`${join(sdkRoot, "package.json")} must declare ${UI_SDK_NAME} with a version`);
  }
  return manifest as UiSdkManifest;
}

/** Resolve the UI SDK package root by manifest identity so it follows workspace moves. */
export function uiSdkRoot(root: string = ROOT): string {
  return resolveSdkRoot("ui", root);
}

/** The package manifest written into the release: explicit exports, declarations, no repo-only dependency. */
export function uiSdkPackageManifest(root: string = ROOT): string {
  const sdkRoot = uiSdkRoot(root);
  const { version, description, devDependencies = {} } = readManifest(sdkRoot);
  const typesReact = devDependencies["@types/react"] ?? "19.3.3";
  const rawReact = devDependencies["react"] ?? "19.3.1";
  const react = rawReact.startsWith("^") ? rawReact : `^${rawReact}`;
  const typescript = devDependencies["typescript"] ?? "^7.0.2";
  const exports: Record<string, { types: string; default: string }> = {};
  for (const entry of UI_SDK_ENTRIES) {
    exports[entry.key] = { types: `./lib/${entry.name}.d.ts`, default: `./lib/${entry.name}.js` };
  }
  return `${JSON.stringify({
    name: UI_SDK_NAME,
    version,
    ...(description === undefined ? {} : { description }),
    type: "module",
    exports,
    files: ["lib", "src", "templates", "README.md"],
    dependencies: { "@types/react": typesReact, typescript },
    peerDependencies: { react },
  }, null, 2)}\n`;
}

function importSpecifiers(text: string): string[] {
  const specifiers: string[] = [];
  for (const match of text.matchAll(/(?:from\s+|import\s*\(\s*)["']([^"']+)["']/g)) {
    specifiers.push(match[1]!);
  }
  return specifiers;
}

function specifierAllowed(specifier: string, entry: UiSdkReleaseEntry): boolean {
  if (specifier.startsWith(".")) {
    // Every released entry is bundled and self-contained; no relative runtime import remains.
    return false;
  }
  if (specifier.startsWith("node:") || NODE_BUILTINS.has(specifier)) {
    return !entry.browserSafe;
  }
  return !entry.browserSafe && (REACT_EXTERNAL as readonly string[]).includes(specifier);
}

async function bundleEntry(sdkRoot: string, entry: UiSdkReleaseEntry): Promise<string> {
  const source = join(sdkRoot, entry.source);
  const result = await Bun.build({
    entrypoints: [source],
    target: entry.browserSafe ? "browser" : "bun",
    format: "esm",
    sourcemap: "none",
    splitting: false,
    minify: false,
    external: entry.browserSafe ? [] : [...REACT_EXTERNAL],
    metafile: true,
    throw: false,
  });
  if (!result.success || result.outputs.length !== 1) {
    const messages = result.logs.map((log) => log.message).join("; ");
    throw new Error(`bundle of ${entry.source} failed: ${messages || "expected one JS output"}`);
  }
  const metafile = (result as unknown as { metafile?: BuildMetafile }).metafile;
  const inputs = Object.keys(metafile?.inputs ?? {});
  if (inputs.length === 0) {
    throw new Error(`bundle of ${entry.source} produced no metafile inputs; SDK isolation cannot be verified`);
  }
  const sdkSourceDir = join(sdkRoot, "src");
  const outside = inputs.map((path) => resolve(process.cwd(), path)).filter((path) => !isWithinDirectory(path, sdkSourceDir));
  if (outside.length > 0) {
    throw new Error(`bundle of ${entry.source} reads inputs outside the UI SDK: ${outside.join(", ")}`);
  }
  const text = await result.outputs[0]!.text();
  const rejected = [...new Set(importSpecifiers(text).filter((specifier) => !specifierAllowed(specifier, entry)))];
  if (rejected.length > 0) {
    throw new Error(`bundle of ${entry.source} imports unsupported modules: ${rejected.join(", ")}`);
  }
  if (entry.browserSafe && /(?:__TAURI_INTERNALS__|\bBun\.|\bprocess\.)/.test(text)) {
    throw new Error(`browser-safe bundle of ${entry.source} reads a non-browser global`);
  }
  const leaked = [sdkRoot, ROOT].flatMap((path) => [path, path.replaceAll("\\", "/")]).filter((path) => text.includes(path));
  if (leaked.length > 0) {
    throw new Error(`bundle of ${entry.source} embeds a repository path`);
  }
  return text;
}

function normalizeDeclarationSpecifiers(text: string): string {
  return text.replace(/((?:from\s+|import\s*\(\s*)["'])(\.[^"']*?)(["'])/g, (_all, before: string, specifier: string, after: string) => {
    const base = specifier.replace(/\.ts$/, "").replace(/\.js$/, "");
    return `${before}${base}.js${after}`;
  });
}

const ALLOWED_DECLARATION_RELATIVE = new Set(UI_SDK_ENTRIES.map((entry) => `./${entry.name}.js`));

function declarationProblems(name: string, text: string): string[] {
  const problems: string[] = [];
  for (const specifier of importSpecifiers(text)) {
    if (specifier === "react" || ALLOWED_DECLARATION_RELATIVE.has(specifier)) {
      continue;
    }
    problems.push(`${name}.d.ts imports ${specifier}`);
  }
  if (importSpecifiers(text).some((specifier) => specifier.endsWith(".ts"))) {
    problems.push(`${name}.d.ts keeps a .ts specifier`);
  }
  return problems;
}

function formatDiagnostic(diagnostic: ts.Diagnostic): string {
  const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n");
  if (diagnostic.file === undefined || diagnostic.start === undefined) {
    return message;
  }
  const position = diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start);
  return `${diagnostic.file.fileName}:${position.line + 1}:${position.character + 1} ${message}`;
}

/** Emit one complete declaration file per explicit entry; relative types refer to shipped sibling declarations. */
function declarationsFor(sdkRoot: string): Map<string, string> {
  const sources = UI_SDK_ENTRIES.map((entry) => join(sdkRoot, entry.source));
  const program = ts.createProgram(sources, {
    target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    lib: ["lib.esnext.d.ts"],
    types: ["bun"],
    strict: true,
    skipLibCheck: true,
    declaration: true,
    emitDeclarationOnly: true,
    allowImportingTsExtensions: true,
    rewriteRelativeImportExtensions: true,
    customConditions: ["repo"],
  });
  const sourceDir = join(sdkRoot, "src");
  const diagnostics = ts.getPreEmitDiagnostics(program).filter((diagnostic) => diagnostic.file !== undefined && isWithinDirectory(diagnostic.file.fileName, sourceDir));
  if (diagnostics.length > 0) {
    throw new Error(`UI SDK declaration diagnostics:\n${diagnostics.map(formatDiagnostic).join("\n")}`);
  }
  const emitted = new Map<string, string>();
  const result = program.emit(undefined, (fileName, text) => {
    const base = fileName.replaceAll("\\", "/").split("/").pop();
    if (base !== undefined) {
      emitted.set(base, text);
    }
  });
  if (result.emitSkipped) {
    throw new Error("UI SDK declaration emit was skipped");
  }
  const expected = new Set(UI_SDK_ENTRIES.map((entry) => `${entry.name}.d.ts`));
  const unexpected = [...emitted.keys()].filter((name) => !expected.has(name));
  if (unexpected.length > 0) {
    throw new Error(`unexpected UI SDK declaration outputs: ${unexpected.join(", ")}`);
  }
  const declarations = new Map<string, string>();
  for (const entry of UI_SDK_ENTRIES) {
    const name = `${entry.name}.d.ts`;
    const raw = emitted.get(name);
    if (raw === undefined) {
      throw new Error(`missing declaration output ${name}`);
    }
    const text = normalizeDeclarationSpecifiers(raw);
    const problems = declarationProblems(entry.name, text);
    if (problems.length > 0) {
      throw new Error(`UI SDK declarations are not self-contained:\n${problems.join("\n")}`);
    }
    declarations.set(name, text);
  }
  return declarations;
}

/**
 * Run by uiModuleBuildCli() (which resolves <sdk>/src/BuildCli.ts) under Bun:
 * the package's ./BuildCli export is ESM for importers, this launcher executes it.
 */
const BUILD_CLI_LAUNCHER = `import { buildAndTypecheckUiModule } from "../lib/BuildCli.js";
import { UI_MODULE_PROBLEM_PREFIX } from "../lib/Template.js";

if (import.meta.main) {
  const problems = await buildAndTypecheckUiModule(process.argv[2] ?? "");
  for (const line of problems) {
    console.log(\`\${UI_MODULE_PROBLEM_PREFIX}\${line}\`);
  }
  process.exit(problems.length > 0 ? 1 : 0);
}
`;

/** The release src/index.ts is a type-check and declaration source: its factory import points at the compiled lib entry. */
function releaseIndexSource(source: string): string {
  const rewritten = source.replace(/(from\s+["'])\.\/Factory(["'])/, "$1../lib/Factory.js$2");
  if (rewritten === source) {
    throw new Error("UI SDK src/index.ts no longer imports ./Factory; update the release source mapping");
  }
  return rewritten;
}

function writeTemplates(sdkRoot: string, outDir: string, version: string): void {
  const source = join(sdkRoot, "templates");
  if (!existsSync(source)) {
    throw new Error(`missing UI SDK templates at ${source}`);
  }
  const target = join(outDir, "templates");
  cpSync(source, target, { recursive: true });
  for (const name of ["module", "composer"]) {
    const file = join(target, name, "package.json");
    if (!existsSync(file)) {
      throw new Error(`missing UI template ${name} package.json`);
    }
    const manifest = JSON.parse(readFileSync(file, "utf8")) as { dependencies?: Record<string, string> };
    manifest.dependencies = { ...manifest.dependencies, [UI_SDK_NAME]: version };
    writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);
  }
}

/**
 * Write the installable UI SDK to `out`:
 * - explicit ESM entries and complete declarations under lib/ (outside src/, the aggregate
 *   release policy reserves src/ for source);
 * - the compiled modules' runtime root is the parent of lib/, so the unchanged template
 *   helpers still resolve <package>/templates, <package>/src/index.ts and <package>/src/BuildCli.ts;
 * - the browser-safe root (and Factory/Components) with no runtime import;
 * - the separate Bun build CLI with templates and the host React identity;
 * - the public type source the declaration generator and module typecheck read.
 */
export async function releaseUiSdk(out: string): Promise<void> {
  const sdkRoot = uiSdkRoot();
  const manifest = readManifest(sdkRoot);
  const outDir = resolve(out);
  const libOut = join(outDir, "lib");
  const srcOut = join(outDir, "src");
  mkdirSync(libOut, { recursive: true });
  mkdirSync(srcOut, { recursive: true });

  for (const entry of UI_SDK_ENTRIES) {
    writeFileSync(join(libOut, `${entry.name}.js`), await bundleEntry(sdkRoot, entry));
  }
  for (const [name, text] of declarationsFor(sdkRoot)) {
    writeFileSync(join(libOut, name), text);
  }
  const indexSource = readFileSync(join(sdkRoot, "src", "index.ts"), "utf8");
  // Members reads <its dir>/index.ts; compiled modules live in lib/.
  writeFileSync(join(libOut, "index.ts"), indexSource);
  // The declaration generator and module typecheck read <sdk>/src/index.ts.
  writeFileSync(join(srcOut, "index.ts"), releaseIndexSource(indexSource));
  writeFileSync(join(srcOut, "BuildCli.ts"), BUILD_CLI_LAUNCHER);

  writeTemplates(sdkRoot, outDir, manifest.version);

  const readme = join(sdkRoot, "README.md");
  if (!existsSync(readme)) {
    throw new Error(`missing UI SDK README at ${readme}`);
  }
  cpSync(readme, join(outDir, "README.md"));

  writeFileSync(join(outDir, "package.json"), uiSdkPackageManifest());
}

async function main(): Promise<void> {
  const out = process.argv[2] ?? UI_SDK_OUT;
  await releaseUiSdk(out);
  console.log(`${UI_SDK_NAME} -> ${resolve(out)}`);
}

if (import.meta.main) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
