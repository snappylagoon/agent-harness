import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, parse as parsePath, posix, relative, resolve, sep } from "node:path";
import ts from "typescript-ast";

import { resolveSdkRoot, resolveWorkspacePackageRoot } from "./PluginSdkPaths";

const ROOT = resolve(import.meta.dir, "..");

/** Stable manifest identity of the browser-safe client SDK. */
export const CLIENT_SDK_NAME = "@agent-harness/client-sdk";
export const CLIENT_SDK_OUT = "dist/sdks/client-sdk";
export const CLIENT_SDK_PROTOCOL = "@agent-harness/protocol";
export const CLIENT_SDK_OPENROUTER = "@agent-harness/openrouter";

/** Workspace packages that are inlined (runtime or declarations) instead of shipped as dependencies. */
const BUNDLED_WORKSPACE_DEPENDENCIES: ReadonlySet<string> = new Set([CLIENT_SDK_PROTOCOL, CLIENT_SDK_OPENROUTER]);

type EntryPlan = {
  readonly key: "." | "./testing";
  readonly source: string;
  readonly file: string;
  readonly types: string;
};

const ENTRY_PLANS: readonly EntryPlan[] = [
  { key: ".", source: "src/index.ts", file: "index.js", types: "index.d.ts" },
  { key: "./testing", source: "src/testing/index.ts", file: "testing/index.js", types: "testing/index.d.ts" },
];

const REQUIRED_RUNTIME_EXPORTS: Readonly<Record<"./index.js" | "./testing/index.js", readonly string[]>> = {
  "./index.js": ["AgentError", "createAiClient", "createClient", "createLocalClient"],
  "./testing/index.js": ["Failure", "createFakeLocal", "fail"],
};

const DECLARATION_TRANSPILE_OPTIONS: ts.CompilerOptions = {
  target: ts.ScriptTarget.ESNext,
  module: ts.ModuleKind.Preserve,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  lib: ["lib.esnext.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"],
  types: [],
  strict: true,
  noUncheckedIndexedAccess: true,
  exactOptionalPropertyTypes: false,
  noImplicitOverride: true,
  noFallthroughCasesInSwitch: true,
  verbatimModuleSyntax: true,
  skipLibCheck: true,
  declaration: true,
  emitDeclarationOnly: true,
  allowImportingTsExtensions: true,
  customConditions: ["repo"],
};

type SourceManifest = {
  readonly name: string;
  readonly version: string;
  readonly description?: string;
  readonly license?: string;
  readonly exports?: Readonly<Record<string, unknown>>;
  readonly dependencies?: Readonly<Record<string, string>>;
};

type RuntimeImport = {
  readonly path: string;
  readonly kind?: string;
  readonly external?: boolean;
};

type RuntimeOutput = {
  readonly imports?: readonly RuntimeImport[];
  readonly exports?: readonly string[];
};

export type ClientSdkBuildMetafile = {
  readonly inputs?: Readonly<Record<string, unknown>>;
  readonly outputs?: Readonly<Record<string, RuntimeOutput>>;
};

/** Resolve the client SDK package root by manifest identity, independent of its workspace folder. */
export function clientSdkRoot(root: string = ROOT): string {
  return resolveSdkRoot("client", root);
}

function workspaceRootOf(packageName: string, root: string): string {
  const resolution = resolveWorkspacePackageRoot(packageName, root);
  if (!resolution.ok) {
    throw new Error(resolution.problems.join("; "));
  }
  return resolution.dir;
}

function relativePosix(from: string, to: string): string {
  return relative(resolve(from), resolve(to)).replaceAll("\\", "/");
}

function isWithinDirectory(file: string, directory: string): boolean {
  const rel = relative(resolve(directory), resolve(file));
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function readSourceManifest(root: string): SourceManifest {
  const pkg = JSON.parse(readFileSync(join(clientSdkRoot(root), "package.json"), "utf8")) as SourceManifest;
  if (pkg.name !== CLIENT_SDK_NAME) {
    throw new Error(`expected ${CLIENT_SDK_NAME} package, found ${String(pkg.name)}`);
  }
  if (typeof pkg.version !== "string" || pkg.version.trim() === "") {
    throw new Error(`${CLIENT_SDK_NAME} has no package version`);
  }
  return pkg;
}

function entrySourceFile(sdkRoot: string, manifest: SourceManifest, plan: EntryPlan): string {
  const exported = manifest.exports?.[plan.key];
  const source = typeof exported === "string" ? exported : plan.source;
  const file = resolve(sdkRoot, source);
  if (!isWithinDirectory(file, sdkRoot) || !existsSync(file)) {
    throw new Error(`${CLIENT_SDK_NAME} export ${plan.key} points at missing source ${source}`);
  }
  return file;
}

/** Published runtime dependencies; bundled workspace packages and the `repo` wildcard never ship. */
export function clientSdkDependencies(manifest: SourceManifest): Readonly<Record<string, string>> {
  const dependencies: Record<string, string> = {};
  for (const [name, specifier] of Object.entries(manifest.dependencies ?? {})) {
    if (specifier.startsWith("workspace:") || name.startsWith("@agent-harness/")) {
      if (!BUNDLED_WORKSPACE_DEPENDENCIES.has(name)) {
        throw new Error(`${CLIENT_SDK_NAME} workspace dependency ${name} is not bundled or published by the release`);
      }
      continue;
    }
    if (specifier.trim() === "" || /^(?:file|link|portal):/.test(specifier)) {
      throw new Error(`${CLIENT_SDK_NAME} dependency ${name} is not a published version range (${specifier})`);
    }
    dependencies[name] = specifier;
  }
  return dependencies;
}

/** The manifest written beside the bundled client: explicit `.` and `./testing` exports only. */
export function clientSdkPackageManifest(root: string = ROOT): string {
  const manifest = readSourceManifest(root);
  const dependencies = clientSdkDependencies(manifest);
  const exports: Record<string, { types: string; default: string }> = {};
  for (const plan of ENTRY_PLANS) {
    exports[plan.key] = { types: `./${plan.types}`, default: `./${plan.file}` };
  }
  return `${JSON.stringify({
    name: manifest.name,
    version: manifest.version,
    ...(manifest.description === undefined ? {} : { description: manifest.description }),
    ...(manifest.license === undefined ? {} : { license: manifest.license }),
    type: "module",
    exports,
    dependencies,
  }, null, 2)}\n`;
}

function externalAllowed(specifier: string, dependencies: readonly string[]): boolean {
  return dependencies.some((dependency) => specifier === dependency || specifier.startsWith(`${dependency}/`));
}

/** Check a Bun.build metafile: only browser-safe SDK/vendored sources and declared published externals. */
export function clientSdkBuildProblems(metafile: ClientSdkBuildMetafile | undefined, dependencies: readonly string[], root: string = ROOT): string[] {
  if (metafile?.inputs === undefined || Object.keys(metafile.inputs).length === 0) {
    return ["Bun.build produced no metafile inputs; client SDK isolation cannot be verified"];
  }
  const sdkRoot = clientSdkRoot(root);
  const protocolRoot = workspaceRootOf(CLIENT_SDK_PROTOCOL, root);
  const openrouterRoot = workspaceRootOf(CLIENT_SDK_OPENROUTER, root);
  const allowedSources = [
    join(sdkRoot, "src"),
    join(protocolRoot, "src"),
    join(openrouterRoot, "src"),
  ];
  const problems: string[] = [];
  for (const input of Object.keys(metafile.inputs)) {
    const file = resolve(root, input);
    if (!allowedSources.some((source) => isWithinDirectory(file, source))) {
      problems.push(`forbidden build input ${relativePosix(root, file)} (only client SDK, protocol and type-only openrouter sources may be bundled)`);
    }
  }
  for (const [output, info] of Object.entries(metafile.outputs ?? {})) {
    for (const item of info.imports ?? []) {
      if (item.external === true) {
        if (!externalAllowed(item.path, dependencies)) {
          problems.push(`undeclared external import ${item.path} in ${output}`);
        }
      } else if (!item.path.startsWith(".")) {
        problems.push(`unexpected non-relative import ${item.path} in ${output}`);
      }
    }
    for (const forbidden of ["@agent-harness/", "@deepseek-ai/", "react", "react-dom", "node:", "bun:"]) {
      if (itemHasPrefix(info.imports ?? [], forbidden)) {
        problems.push(`forbidden runtime import prefix ${forbidden} in ${output}`);
      }
    }
  }
  return [...new Set(problems)];
}

function itemHasPrefix(imports: readonly RuntimeImport[], prefix: string): boolean {
  return imports.some((item) => item.path.startsWith(prefix));
}

/** Runtime export names the release must keep for local, remote and testing consumers. */
export function clientSdkExportProblems(metafile: ClientSdkBuildMetafile | undefined): string[] {
  const outputs = metafile?.outputs ?? {};
  const problems: string[] = [];
  for (const [file, required] of Object.entries(REQUIRED_RUNTIME_EXPORTS)) {
    const info = outputs[file];
    if (info === undefined) {
      problems.push(`missing runtime output ${file}`);
      continue;
    }
    const exported = new Set(info.exports ?? []);
    for (const name of required) {
      if (!exported.has(name)) {
        problems.push(`runtime output ${file} does not export ${name}`);
      }
    }
  }
  return problems;
}

function formatDiagnostics(diagnostics: readonly ts.Diagnostic[], root: string): string {
  return diagnostics.map((diagnostic) => {
    const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n");
    if (diagnostic.file === undefined || diagnostic.start === undefined) return message;
    const { line, character } = diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start);
    return `${relativePosix(root, diagnostic.file.fileName)}:${line + 1}:${character + 1} ${message}`;
  }).join("\n");
}

type DeclarationPaths = {
  readonly root: string;
  readonly sdkPrefix: string;
  readonly protocolPrefix: string;
  readonly openrouterPrefix: string;
};

function declarationPaths(root: string): DeclarationPaths {
  const sdkRoot = clientSdkRoot(root);
  const protocolRoot = workspaceRootOf(CLIENT_SDK_PROTOCOL, root);
  const openrouterRoot = workspaceRootOf(CLIENT_SDK_OPENROUTER, root);
  const prefix = (dir: string): string => `${relativePosix(root, dir)}/`;
  return {
    root,
    sdkPrefix: prefix(join(sdkRoot, "src")),
    protocolPrefix: prefix(join(protocolRoot, "src")),
    openrouterPrefix: prefix(join(openrouterRoot, "src")),
  };
}

function emittedOutputPath(emittedRelative: string, paths: DeclarationPaths): string | undefined {
  if (emittedRelative.startsWith(paths.sdkPrefix)) return emittedRelative.slice(paths.sdkPrefix.length);
  if (emittedRelative.startsWith(paths.protocolPrefix)) return `_vendor/protocol/${emittedRelative.slice(paths.protocolPrefix.length)}`;
  if (emittedRelative.startsWith(paths.openrouterPrefix)) return `_vendor/openrouter/${emittedRelative.slice(paths.openrouterPrefix.length)}`;
  return undefined;
}

type DeclarationResolver = {
  readonly paths: DeclarationPaths;
  readonly emitted: ReadonlySet<string>;
  readonly dependencies: readonly string[];
};

function resolveRelativeDeclaration(fromEmitted: string, specifier: string, emitted: ReadonlySet<string>): string {
  const joined = posix.normalize(posix.join(posix.dirname(fromEmitted), specifier));
  const base = joined.replace(/\.(?:d\.)?tsx?$/, "").replace(/\.js$/, "");
  const candidates = [`${base}.d.ts`, `${base}/index.d.ts`];
  const found = candidates.find((candidate) => emitted.has(candidate));
  if (found === undefined) {
    throw new Error(`declaration ${fromEmitted}: cannot resolve relative import ${specifier}`);
  }
  return found;
}

function resolvePackageDeclaration(specifier: string, paths: DeclarationPaths, emitted: ReadonlySet<string>): string {
  const locate = (packageName: string, prefix: string): string => {
    const subpath = specifier === packageName ? "index" : specifier.slice(packageName.length + 1);
    const candidates = [`${prefix}${subpath}.d.ts`, `${prefix}${subpath}/index.d.ts`];
    const found = candidates.find((candidate) => emitted.has(candidate));
    if (found === undefined) {
      throw new Error(`cannot resolve vendored declaration ${specifier}`);
    }
    return found;
  };
  if (specifier === CLIENT_SDK_PROTOCOL || specifier.startsWith(`${CLIENT_SDK_PROTOCOL}/`)) {
    return locate(CLIENT_SDK_PROTOCOL, paths.protocolPrefix);
  }
  if (specifier === CLIENT_SDK_OPENROUTER || specifier.startsWith(`${CLIENT_SDK_OPENROUTER}/`)) {
    return locate(CLIENT_SDK_OPENROUTER, paths.openrouterPrefix);
  }
  throw new Error(`unpublished package import ${specifier} in released client SDK declarations`);
}

function rewrittenSpecifier(fromEmitted: string, outPath: string, specifier: string, resolver: DeclarationResolver): string | undefined {
  if (externalAllowed(specifier, resolver.dependencies)) return undefined;
  const target = specifier.startsWith(".")
    ? resolveRelativeDeclaration(fromEmitted, specifier, resolver.emitted)
    : resolvePackageDeclaration(specifier, resolver.paths, resolver.emitted);
  const targetOut = emittedOutputPath(target, resolver.paths);
  if (targetOut === undefined) {
    throw new Error(`declaration target ${target} is outside the released SDK tree`);
  }
  const relativeSpecifier = posix.relative(posix.dirname(outPath), targetOut).replace(/\.d\.ts$/, ".js");
  return relativeSpecifier.startsWith(".") ? relativeSpecifier : `./${relativeSpecifier}`;
}

function rewriteDeclaration(emittedRelative: string, outPath: string, text: string, resolver: DeclarationResolver): string {
  const source = ts.createSourceFile(outPath, text, ts.ScriptTarget.Latest, true);
  const edits: { readonly start: number; readonly end: number; readonly value: string }[] = [];
  const visitSpecifier = (literal: ts.StringLiteral): void => {
    const value = rewrittenSpecifier(emittedRelative, outPath, literal.text, resolver);
    if (value !== undefined && value !== literal.text) {
      edits.push({ start: literal.getStart(source) + 1, end: literal.getEnd() - 1, value });
    }
  };
  const visit = (node: ts.Node): void => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier !== undefined && ts.isStringLiteral(node.moduleSpecifier)) {
      visitSpecifier(node.moduleSpecifier);
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) {
      visitSpecifier(node.argument.literal);
    } else if (ts.isExternalModuleReference(node) && node.expression !== undefined && ts.isStringLiteral(node.expression)) {
      visitSpecifier(node.expression);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  edits.sort((a, b) => b.start - a.start);
  let output = text;
  for (const edit of edits) {
    output = output.slice(0, edit.start) + edit.value + output.slice(edit.end);
  }
  return output;
}

const declarationCache = new Map<string, ReadonlyMap<string, string>>();

function generateDeclarations(root: string, log: (line: string) => void): ReadonlyMap<string, string> {
  const sdkRoot = clientSdkRoot(root);
  const cached = declarationCache.get(sdkRoot);
  if (cached !== undefined) return cached;
  const manifest = readSourceManifest(root);
  const protocolRoot = workspaceRootOf(CLIENT_SDK_PROTOCOL, root);
  const openrouterRoot = workspaceRootOf(CLIENT_SDK_OPENROUTER, root);
  const dependencies = Object.keys(clientSdkDependencies(manifest));
  const paths = declarationPaths(root);
  const stage = mkdtempSync(join(tmpdir(), "client-sdk-declarations-"));
  try {
    log("declare portable types");
    const options: ts.CompilerOptions = {
      ...DECLARATION_TRANSPILE_OPTIONS,
      rootDir: root,
      outDir: stage,
      baseUrl: root,
      paths: {
        [CLIENT_SDK_PROTOCOL]: [join(protocolRoot, "src", "index.ts")],
        [`${CLIENT_SDK_PROTOCOL}/*`]: [join(protocolRoot, "src", "*")],
        [CLIENT_SDK_OPENROUTER]: [join(openrouterRoot, "src", "index.ts")],
        [`${CLIENT_SDK_OPENROUTER}/*`]: [join(openrouterRoot, "src", "*")],
      },
    };
    const entrypoints = ENTRY_PLANS.map((plan) => entrySourceFile(sdkRoot, manifest, plan));
    const program = ts.createProgram(entrypoints, options);
    const emit = program.emit(undefined, undefined, undefined, true);
    const diagnostics = [...ts.getPreEmitDiagnostics(program), ...emit.diagnostics];
    if (diagnostics.length > 0) {
      throw new Error(`declaration emit of ${CLIENT_SDK_NAME} failed:\n${formatDiagnostics(diagnostics, root)}`);
    }
    const emittedFiles = readdirSync(stage, { recursive: true })
      .map(String)
      .map((file) => file.replaceAll("\\", "/"))
      .filter((file) => file.endsWith(".d.ts"))
      .sort();
    if (emittedFiles.length === 0) {
      throw new Error(`declaration emit of ${CLIENT_SDK_NAME} produced no files`);
    }
    const emitted = new Set(emittedFiles);
    const resolver: DeclarationResolver = { paths, emitted, dependencies };
    const declarations = new Map<string, string>();
    for (const emittedRelative of emittedFiles) {
      const outPath = emittedOutputPath(emittedRelative, paths);
      if (outPath === undefined) {
        throw new Error(`declaration emit produced unexpected file ${emittedRelative}`);
      }
      const text = readFileSync(join(stage, emittedRelative), "utf8");
      declarations.set(outPath, rewriteDeclaration(emittedRelative, outPath, text, resolver));
    }
    for (const plan of ENTRY_PLANS) {
      if (!declarations.has(plan.types)) {
        throw new Error(`declaration emit is missing ${plan.types} for ${plan.key}`);
      }
    }
    declarationCache.set(sdkRoot, declarations);
    return declarations;
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

/** Every static import, re-export and import() type/call specifier in a JS or declaration file. */
function moduleSpecifiers(file: string, text: string): string[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier !== undefined && ts.isStringLiteral(node.moduleSpecifier)) {
      found.push(node.moduleSpecifier.text);
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) {
      found.push(node.argument.literal.text);
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && node.arguments[0] !== undefined && ts.isStringLiteral(node.arguments[0])) {
      found.push(node.arguments[0].text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

const FORBIDDEN_RUNTIME_CODE: readonly (readonly [string, RegExp])[] = [
  ["Bun runtime", /\bBun\s*\./],
  ["Node process global", /\bprocess\s*\.\s*(?:env|versions|platform|argv|exit|nextTick|cwd|stdout|stderr|on)\b/],
  ["CommonJS require", /\brequire\s*\(/],
  ["React", /\bReact\b/],
  ["React DOM", /\breact-dom\b/],
  ["JSX runtime", /\bjsx-runtime\b/],
  ["Cordis host runtime", /@deepseek-ai\/cordis/],
  ["engine source", /packages\/(?:host|core|api|kernel|storage|agent|sessions|harnesses)\//],
];

/** Scan released files for forbidden module specifiers, runtimes or engine source. */
export function clientSdkReleaseProblems(releaseDir: string, dependencies: readonly string[]): string[] {
  const problems: string[] = [];
  const files = readdirSync(releaseDir, { recursive: true }).map(String).filter((file) => {
    const full = join(releaseDir, file);
    return statSync(full).isFile() && /\.(?:js|d\.ts)$/.test(file);
  });
  for (const file of files) {
    const text = readFileSync(join(releaseDir, file), "utf8");
    for (const specifier of moduleSpecifiers(file, text)) {
      if (specifier.startsWith(".")) {
        const target = resolve(dirname(join(releaseDir, file)), specifier);
        if (!existsSync(target) && !existsSync(target.replace(/\.js$/, ".d.ts")) && !existsSync(target.replace(/\.js$/, ".ts"))) {
          problems.push(`${file}: broken relative import ${specifier}`);
        }
        continue;
      }
      if (externalAllowed(specifier, dependencies)) continue;
      problems.push(`${file}: forbidden module specifier ${specifier}`);
    }
    if (file.endsWith(".js")) {
      for (const [label, pattern] of FORBIDDEN_RUNTIME_CODE) {
        if (pattern.test(text)) problems.push(`${file}: forbidden ${label}`);
      }
    }
  }
  return problems;
}

function assertSafeOutput(outDir: string): void {
  const root = resolve(ROOT);
  const rel = relative(outDir, root);
  if (rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))) {
    throw new Error(`refusing to replace ${outDir}: it contains the repository root`);
  }
  if (outDir === parsePath(outDir).root) {
    throw new Error(`refusing to replace the filesystem root ${outDir}`);
  }
}

/** Build and write the installable, browser-safe client SDK package into `out`. */
export async function releaseClientSdk(out: string): Promise<void> {
  const started = Date.now();
  const stamp = (step: string): void => console.log(`[${((Date.now() - started) / 1000).toFixed(1)}s] ${step}`);
  const root = ROOT;
  const outDir = resolve(out);
  assertSafeOutput(outDir);
  const sdkRoot = clientSdkRoot(root);
  const manifest = readSourceManifest(root);
  const dependencies = Object.keys(clientSdkDependencies(manifest));
  const stage = mkdtempSync(join(tmpdir(), "client-sdk-release-"));
  const releaseDir = join(stage, "package");
  try {
    mkdirSync(releaseDir, { recursive: true });
    stamp(`bundle ${relativePosix(root, sdkRoot)} (., ./testing)`);
    const build = await Bun.build({
      entrypoints: ENTRY_PLANS.map((plan) => entrySourceFile(sdkRoot, manifest, plan)),
      outdir: releaseDir,
      root: join(sdkRoot, "src"),
      target: "browser",
      format: "esm",
      splitting: true,
      external: dependencies,
      minify: { whitespace: true, identifiers: false, syntax: true },
      naming: { entry: "[dir]/[name].[ext]", chunk: "chunks/[name]-[hash].[ext]" },
      metafile: true,
    });
    if (!build.success || build.outputs.length === 0) {
      throw new Error(`bundle of ${CLIENT_SDK_NAME} failed: ${build.logs.map((log) => log.message).join("; ")}`);
    }
    const metafile = (build as unknown as { metafile?: ClientSdkBuildMetafile }).metafile;
    stamp("check runtime isolation");
    const buildProblems = [...clientSdkBuildProblems(metafile, dependencies, root), ...clientSdkExportProblems(metafile)];
    if (buildProblems.length > 0) {
      throw new Error(`client SDK isolation failed:\n${buildProblems.map((problem) => ` - ${problem}`).join("\n")}`);
    }
    stamp("generate portable declarations");
    const declarations = generateDeclarations(root, stamp);
    stamp(`write ${declarations.size} declaration files`);
    for (const [file, text] of declarations) {
      const target = join(releaseDir, file);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, text);
    }
    writeFileSync(join(releaseDir, "package.json"), clientSdkPackageManifest(root));
    const readme = join(sdkRoot, "README.md");
    if (!existsSync(readme)) {
      throw new Error(`missing client SDK README at ${readme}`);
    }
    cpSync(readme, join(releaseDir, "README.md"));
    stamp("verify release contents");
    const releaseProblems = clientSdkReleaseProblems(releaseDir, dependencies);
    if (releaseProblems.length > 0) {
      throw new Error(`client SDK release check failed:\n${releaseProblems.map((problem) => ` - ${problem}`).join("\n")}`);
    }
    stamp(`replace ${relativePosix(process.cwd(), outDir) || "."}`);
    rmSync(outDir, { recursive: true, force: true });
    mkdirSync(dirname(outDir), { recursive: true });
    cpSync(releaseDir, outDir, { recursive: true });
    stamp("done");
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

/** CLI output path: the explicit argument or the standard dist/sdks/client-sdk folder. */
export function clientSdkCliOut(argv: readonly string[]): string {
  if (argv.length > 1) {
    throw new Error("usage: bun scripts/ClientSdkRelease.ts [out]");
  }
  return argv[0] ?? CLIENT_SDK_OUT;
}

async function main(): Promise<void> {
  const out = clientSdkCliOut(process.argv.slice(2));
  const timer = setTimeout(() => {
    console.error("STALE: client-sdk-release");
    process.exit(1);
  }, 300_000);
  try {
    await releaseClientSdk(out);
  } finally {
    clearTimeout(timer);
  }
}

if (import.meta.main) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
