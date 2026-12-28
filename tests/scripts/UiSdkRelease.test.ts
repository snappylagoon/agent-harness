import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { HARNESS_NAME } from "@agent-harness/core/Identity";
import { UI_SDK_COMPONENTS } from "@agent-harness/ui-sdk/Components";
import { uiSdkDeclarations } from "@agent-harness/ui-sdk/Declarations";

import { UI_SDK_ENTRIES, UI_SDK_NAME, UI_SDK_OUT, releaseUiSdk, uiSdkRoot } from "../../scripts/UiSdkRelease";

const REPO = resolve(import.meta.dir, "../..");
const WORK_ROOT = join(REPO, "work");
const SDK_ROOT = uiSdkRoot(REPO);
const TSC_BIN = join(REPO, "node_modules", "typescript", "bin", "tsc");
const TIMEOUT_MS = 60_000;
mkdirSync(WORK_ROOT, { recursive: true });

const NODE_BUILTINS = new Set([...builtinModules, ...builtinModules.map((name) => `node:${name}`), "bun"]);
const PACKAGE_SCOPE = `@${HARNESS_NAME}`;

const EXPORTS: Readonly<Record<string, string>> = {
  ".": "index",
  "./Build": "Build",
  "./BuildCli": "BuildCli",
  "./Factory": "Factory",
  "./Components": "Components",
  "./Declarations": "Declarations",
  "./Template": "Template",
  "./Members": "Members",
};

const temps: string[] = [];
const releaseDir = mkdtempSync(join(WORK_ROOT, "ui-sdk-release-"));
temps.push(releaseDir);

beforeAll(async () => {
  await releaseUiSdk(releaseDir);
});

afterAll(() => {
  for (const dir of temps.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function normPath(path: string): string {
  const slashes = path.replaceAll("\\", "/");
  return process.platform === "win32" ? slashes.toLowerCase() : slashes;
}

function importSpecifiers(text: string): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(/(?:from\s+|import\s*\(\s*)["']([^"']+)["']/g)) {
    found.push(match[1]!);
  }
  return found;
}

function installedPackage(name: string): string {
  const direct = join(REPO, "node_modules", ...name.split("/"));
  if (existsSync(direct)) {
    return direct;
  }
  const bunStore = join(REPO, "node_modules", ".bun");
  const prefix = `${name.replaceAll("/", "+")}@`;
  for (const entry of readdirSync(bunStore)) {
    if (!entry.startsWith(prefix)) continue;
    const candidate = join(bunStore, entry, "node_modules", ...name.split("/"));
    if (existsSync(candidate)) return candidate;
  }
  throw new Error(`missing installed package ${name}`);
}

function linkDirectory(target: string, destination: string): void {
  mkdirSync(dirname(destination), { recursive: true });
  symlinkSync(target, destination, process.platform === "win32" ? "junction" : "dir");
}

/**
 * An isolated installation inside worktree work/: the released package is copied
 * (not linked) into node_modules/@agent-harness/ui-sdk and only its declared npm
 * dependencies and host React peer are linked from the installed packages.
 */
function makeFixture(options: { readonly typescript?: boolean } = {}): string {
  const fixture = mkdtempSync(join(WORK_ROOT, "ui-sdk-release-consumer-"));
  temps.push(fixture);
  writeFileSync(join(fixture, "package.json"), `${JSON.stringify({ name: "ui-sdk-fixture", private: true, type: "module" }, null, 2)}\n`);
  writeFileSync(join(fixture, "tsconfig.json"), `${JSON.stringify({ compilerOptions: { paths: {} } }, null, 2)}\n`);
  mkdirSync(join(fixture, "tmp"), { recursive: true });
  mkdirSync(join(fixture, "home"), { recursive: true });
  const nodeModules = join(fixture, "node_modules");
  cpSync(releaseDir, join(nodeModules, PACKAGE_SCOPE, "ui-sdk"), { recursive: true });
  const packages = options.typescript === false ? ["react", "@types/react", "csstype"] : ["react", "@types/react", "csstype", "typescript"];
  for (const name of packages) {
    linkDirectory(installedPackage(name), join(nodeModules, ...name.split("/")));
  }
  return fixture;
}

function offlineEnv(fixture: string): Readonly<Record<string, string | undefined>> {
  return {
    AGENT_HARNESS_UI_SDK_DIR: undefined,
    AGENT_HARNESS_BUN: process.execPath,
    BUN_CONFIG_REGISTRY: "http://127.0.0.1:9",
    BUN_INSTALL_CACHE_DIR: join(fixture, "bun-cache"),
    XDG_CACHE_HOME: join(fixture, "home"),
    HOME: join(fixture, "home"),
    USERPROFILE: join(fixture, "home"),
    TMPDIR: join(fixture, "tmp"),
    TEMP: join(fixture, "tmp"),
    TMP: join(fixture, "tmp"),
  };
}

function runBun(cwd: string, args: readonly string[], envOverrides: Readonly<Record<string, string | undefined>> = {}): { status: number | null; stdout: string; stderr: string } {
  const env: Record<string, string | undefined> = { ...process.env };
  delete env["AGENT_HARNESS_UI_SDK_DIR"];
  for (const [name, value] of Object.entries(envOverrides)) {
    if (value === undefined) delete env[name];
    else env[name] = value;
  }
  const done = spawnSync(process.execPath, [...args], { cwd, env, encoding: "utf8", timeout: TIMEOUT_MS, windowsHide: true });
  return { status: done.status, stdout: done.stdout ?? "", stderr: done.stderr ?? "" };
}

async function buildBrowserBundle(fixture: string): Promise<string> {
  const entry = join(fixture, "browser-entry.ts");
  writeFileSync(
    entry,
    `import { Button, defineUiModule } from "@agent-harness/ui-sdk";\nexport const button = Button;\nexport const factory = defineUiModule((_api: unknown) => null);\n`,
  );
  const result = await Bun.build({
    entrypoints: [entry],
    outdir: join(fixture, "browser-out"),
    target: "browser",
    format: "esm",
    sourcemap: "none",
    splitting: false,
    minify: false,
  });
  if (!result.success || result.outputs.length !== 1) {
    throw new Error(`browser bundle failed: ${result.logs.map((log) => log.message).join("; ")}`);
  }
  return result.outputs[0]!.path;
}

describe("the released UI SDK package", () => {
  test("is installable ESM with explicit exports, declarations and no repo-only dependencies", () => {
    expect(UI_SDK_OUT).toBe("dist/sdks/ui-sdk");
    expect(UI_SDK_NAME).toBe("@agent-harness/ui-sdk");
    expect(UI_SDK_ENTRIES.map((entry) => entry.key).sort()).toEqual(Object.keys(EXPORTS).sort());

    const sourceManifest = JSON.parse(readFileSync(join(SDK_ROOT, "package.json"), "utf8")) as { version: string };
    const manifest = JSON.parse(readFileSync(join(releaseDir, "package.json"), "utf8")) as {
      name: string;
      version: string;
      type: string;
      exports: Record<string, { types?: string; default?: string; [key: string]: unknown }>;
      dependencies?: Record<string, string>;
      peerDependencies?: Record<string, string>;
    };
    expect(manifest.name).toBe(UI_SDK_NAME);
    expect(manifest.version).toBe(sourceManifest.version);
    expect(manifest.type).toBe("module");
    expect(Object.keys(manifest.exports).sort()).toEqual(Object.keys(EXPORTS).sort());
    for (const [key, name] of Object.entries(EXPORTS)) {
      const entry = manifest.exports[key]!;
      expect(Object.keys(entry).sort()).toEqual(["default", "types"]);
      expect(entry.default).toBe(`./lib/${name}.js`);
      expect(entry.types).toBe(`./lib/${name}.d.ts`);
      expect(entry.default).not.toContain("/src/");
      expect(entry.types).not.toContain("/src/");
      expect(existsSync(join(releaseDir, entry.default!))).toBe(true);
      expect(existsSync(join(releaseDir, entry.types!))).toBe(true);
    }
    expect(manifest.dependencies).toEqual({ "@types/react": "19.3.3", typescript: "^7.0.2" });
    expect(manifest.peerDependencies).toEqual({ react: "^19.3.1" });
    const serialized = JSON.stringify({ dependencies: manifest.dependencies, peerDependencies: manifest.peerDependencies });
    expect(serialized).not.toContain("workspace:");
    expect(serialized).not.toContain("@agent-harness/");

    expect(existsSync(join(releaseDir, "README.md"))).toBe(true);
    expect(readFileSync(join(releaseDir, "README.md"), "utf8")).toBe(readFileSync(join(SDK_ROOT, "README.md"), "utf8"));
    expect(existsSync(join(releaseDir, "lib", "index.ts"))).toBe(true);
    expect(existsSync(join(releaseDir, "src", "index.ts"))).toBe(true);
    expect(readFileSync(join(releaseDir, "src", "index.ts"), "utf8")).toContain("../lib/Factory.js");
    expect(existsSync(join(releaseDir, "src", "BuildCli.ts"))).toBe(true);
    expect(readdirSync(join(releaseDir, "src")).sort()).toEqual(["BuildCli.ts", "index.ts"]);
    for (const template of ["module", "composer"]) {
      const dir = join(releaseDir, "templates", template);
      expect(existsSync(join(dir, "ui.plugin.json"))).toBe(true);
      expect(existsSync(join(dir, "src", "index.tsx"))).toBe(true);
      const templateManifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { dependencies: Record<string, string> };
      expect(templateManifest.dependencies["@agent-harness/ui-sdk"]).toBe(manifest.version);
    }

    const scanned = [
      ...readdirSync(join(releaseDir, "lib")).map((name) => ({ file: name, text: readFileSync(join(releaseDir, "lib", name), "utf8") })),
      ...["index.ts", "BuildCli.ts"].map((name) => ({ file: `src/${name}`, text: readFileSync(join(releaseDir, "src", name), "utf8") })),
    ];
    for (const { file, text } of scanned) {
      expect(text).not.toContain(REPO);
      expect(text).not.toContain(REPO.replaceAll("\\", "/"));
      expect(text).not.toContain("workspace:");
      const source = file.endsWith(".ts") && !file.endsWith(".d.ts");
      if (source) {
        for (const specifier of importSpecifiers(text)) {
          const allowed = specifier === "react" || specifier.startsWith("./") || specifier.startsWith("../");
          expect(allowed, `${file} imports ${specifier}`).toBe(true);
          expect(specifier).not.toContain("typescript-ast");
        }
        continue;
      }
      if (!file.endsWith(".js") && !file.endsWith(".d.ts")) continue;
      const entry = UI_SDK_ENTRIES.find((one) => file.startsWith(`${one.name}.`));
      expect(entry).toBeDefined();
      for (const specifier of importSpecifiers(text)) {
        const runtimeExternal =
          !entry!.browserSafe &&
          (specifier === "react" || specifier === "react/jsx-runtime" || specifier === "react/jsx-dev-runtime" || NODE_BUILTINS.has(specifier));
        const declarationSibling = file.endsWith(".d.ts") && specifier === "react";
        const declarationRelative = file.endsWith(".d.ts") && specifier.startsWith("./") && specifier.endsWith(".js");
        const allowed = declarationSibling || declarationRelative || runtimeExternal;
        expect(allowed, `${file} imports ${specifier}`).toBe(true);
        expect(specifier).not.toContain("workspace:");
        expect(specifier).not.toContain("typescript-ast");
      }
    }
  });

  test("browser-safe entries have no runtime imports and read the host React identity", async () => {
    for (const name of ["index", "Factory", "Components"]) {
      const text = readFileSync(join(releaseDir, "lib", `${name}.js`), "utf8");
      expect(importSpecifiers(text)).toEqual([]);
      expect(text).not.toMatch(/node:|\bBun\.|\bprocess\.|__TAURI_INTERNALS__|ReactCurrentDispatcher/);
    }
    const indexText = readFileSync(join(releaseDir, "lib", "index.js"), "utf8");
    expect(indexText).toContain("__AGENT_HARNESS_UI__");

    const fixture = makeFixture();
    const sdkDir = join(fixture, "node_modules", PACKAGE_SCOPE, "ui-sdk");
    const withoutHost = join(fixture, "probe-without-host.ts");
    writeFileSync(
      withoutHost,
      `let message = "";
try { await import("@agent-harness/ui-sdk"); } catch (error) { message = error instanceof Error ? error.message : String(error); }
console.log(JSON.stringify({ message }));
`,
    );
    const missing = runBun(fixture, [withoutHost]);
    expect(missing.stderr).toBe("");
    expect(missing.status).toBe(0);
    const missingReport = JSON.parse(missing.stdout) as { message: string };
    expect(missingReport.message).toContain("@agent-harness/ui-sdk was used outside the host: __AGENT_HARNESS_UI__ is not installed");

    const probe = join(fixture, "probe-root.ts");
    writeFileSync(
      probe,
      `const components = await import("@agent-harness/ui-sdk/Components");
const names: readonly string[] = components.UI_SDK_COMPONENTS;
const hostComponents: Record<string, unknown> = {};
for (const name of names) hostComponents[name] = () => name;
(globalThis as Record<string, unknown>).__AGENT_HARNESS_UI__ = { contract: 5, react: {}, jsxRuntime: {}, ui: hostComponents };
const sdk = await import("@agent-harness/ui-sdk") as Record<string, unknown>;
const factory = (api: unknown) => api;
const keys = Object.keys(sdk).sort();
const identity = names.every((name) => sdk[name] === hostComponents[name]);
console.log(JSON.stringify({
  keys,
  expected: [...names, "defineUiModule"].sort(),
  identity,
  defineIdentity: (sdk.defineUiModule as (value: unknown) => unknown)(factory) === factory,
}));
`,
    );
    const ran = runBun(fixture, [probe]);
    expect(ran.stderr).toBe("");
    expect(ran.status).toBe(0);
    const report = JSON.parse(ran.stdout) as { keys: string[]; expected: string[]; identity: boolean; defineIdentity: boolean };
    expect(report.keys).toEqual(report.expected);
    expect(report.identity).toBe(true);
    expect(report.defineIdentity).toBe(true);

    const bundle = await buildBrowserBundle(fixture);
    const bundledText = readFileSync(bundle, "utf8");
    expect(importSpecifiers(bundledText)).toEqual([]);
    expect(bundledText).toContain("__AGENT_HARNESS_UI__");
    expect(bundledText).not.toMatch(/node:|\bBun\.|ReactCurrentDispatcher|Invalid hook call|__TAURI_INTERNALS__/);

    const browserProbe = join(fixture, "probe-browser.ts");
    writeFileSync(
      browserProbe,
      `import { pathToFileURL } from "node:url";
const hostButton = () => "host";
(globalThis as Record<string, unknown>).__AGENT_HARNESS_UI__ = { contract: 5, react: {}, jsxRuntime: {}, ui: { Button: hostButton } };
const built = await import(pathToFileURL(process.argv[2]!).href) as { button: unknown; factory: unknown };
console.log(JSON.stringify({ identity: built.button === hostButton, factory: typeof built.factory }));
`,
    );
    const browserRan = runBun(fixture, [browserProbe, bundle]);
    expect(browserRan.stderr).toBe("");
    expect(browserRan.status).toBe(0);
    expect(JSON.parse(browserRan.stdout)).toEqual({ identity: true, factory: "function" });
    expect(existsSync(sdkDir)).toBe(true);
  });

  test("every entry resolves from an isolated install and its declarations typecheck completely", () => {
    const fixture = makeFixture();
    const sdkDir = join(fixture, "node_modules", PACKAGE_SCOPE, "ui-sdk");
    const probe = join(fixture, "probe-exports.ts");
    writeFileSync(
      probe,
      `import { existsSync } from "node:fs";
const template = await import("@agent-harness/ui-sdk/Template");
const components = await import("@agent-harness/ui-sdk/Components");
const declarations = await import("@agent-harness/ui-sdk/Declarations");
const members = await import("@agent-harness/ui-sdk/Members");
const build = await import("@agent-harness/ui-sdk/Build");
const buildCli = await import("@agent-harness/ui-sdk/BuildCli");
const factory = await import("@agent-harness/ui-sdk/Factory");
console.log(JSON.stringify({
  keys: {
    Template: Object.keys(template).sort(),
    Build: Object.keys(build).sort(),
    BuildCli: Object.keys(buildCli).sort(),
    Declarations: Object.keys(declarations).sort(),
    Members: Object.keys(members).sort(),
    Factory: Object.keys(factory).sort(),
    Components: Object.keys(components).sort(),
  },
  root: template.uiSdkRoot(),
  templateDirs: [existsSync(template.uiModuleTemplateDir() + "/ui.plugin.json"), existsSync(template.uiComposerTemplateDir() + "/ui.plugin.json")],
  buildCliPath: template.uiModuleBuildCli(),
  buildCliExists: existsSync(template.uiModuleBuildCli()),
  indexSourceExists: existsSync(template.uiSdkIndexSource()),
  declarations: declarations.uiSdkDeclarations(),
  declarationComponents: declarations.uiSdkTypeSources().components,
  exportNames: members.sdkExportNames(),
  members: members.membersOfSdkType("UiPluginApi"),
  hint: members.sdkHint("src/index.tsx(1,10): error TS2305: Module '\\"@agent-harness/ui-sdk\\"' has no exported member 'Buton'."),
  bun: buildCli.resolveUiBunExecutable(),
}));
`,
    );
    const ran = runBun(fixture, [probe]);
    expect(ran.stderr).toBe("");
    expect(ran.status).toBe(0);
    const report = JSON.parse(ran.stdout) as {
      keys: Record<string, string[]>;
      root: string;
      templateDirs: boolean[];
      buildCliPath: string;
      buildCliExists: boolean;
      indexSourceExists: boolean;
      declarations: string;
      declarationComponents: string[];
      exportNames: string[];
      members: string[] | null;
      hint: string | null;
      bun: string;
    };
    expect(report.keys).toEqual({
      Template: ["UI_MODULE_PROBLEM_PREFIX", "UI_MODULE_SOURCE_ENTRIES", "UI_SDK_DECLARATION_FILE", "UI_SDK_DIR_ENV", "uiComposerTemplateDir", "uiModuleBuildCli", "uiModuleTemplateDir", "uiSdkIndexSource", "uiSdkRoot"],
      Build: ["buildUiModule"],
      BuildCli: ["UI_BUN_ENV", "buildAndTypecheckUiModule", "resolveUiBunExecutable"],
      Declarations: ["uiSdkDeclarations", "uiSdkTypeSources"],
      Members: ["membersOfSdkType", "sdkExportNames", "sdkHint"],
      Factory: ["defineUiModule"],
      Components: ["UI_SDK_COMPONENTS"],
    });
    expect(normPath(report.root)).toBe(normPath(sdkDir));
    expect(report.templateDirs).toEqual([true, true]);
    expect(normPath(report.buildCliPath)).toBe(normPath(join(sdkDir, "src", "BuildCli.ts")));
    expect(report.buildCliExists).toBe(true);
    expect(report.indexSourceExists).toBe(true);
    expect(report.declarations).toBe(uiSdkDeclarations());
    expect(report.declarationComponents).toEqual([...UI_SDK_COMPONENTS]);
    expect(report.exportNames).toEqual(expect.arrayContaining(["Button", "Card", "defineUiModule"]));
    expect(report.members).toEqual(expect.arrayContaining(["composer", "chat", "contract", "client", "navigate", "toast", "theme", "store"]));
    expect(report.hint).toContain("available exports of @agent-harness/ui-sdk: ");
    expect(report.hint).toContain("Button");
    expect(typeof report.bun).toBe("string");

    const consumer = join(fixture, "consumer.tsx");
    writeFileSync(
      consumer,
      `import { Card, defineUiModule as defineRoot, type PluginStore, type ScopedClient, type UiChatApi, type UiChatItem, type UiComposerApi, type UiComposerAttachment, type UiComponent, type UiHostObject, type UiModuleFactory, type UiModuleProps, type UiPaneApi, type UiPluginApi } from "@agent-harness/ui-sdk";
import { defineUiModule } from "@agent-harness/ui-sdk/Factory";
import { UI_SDK_COMPONENTS } from "@agent-harness/ui-sdk/Components";
import { buildUiModule, type BuildUiModuleOptions, type BuildUiModuleResult } from "@agent-harness/ui-sdk/Build";
import { UI_BUN_ENV, buildAndTypecheckUiModule, resolveUiBunExecutable } from "@agent-harness/ui-sdk/BuildCli";
import { uiSdkDeclarations, uiSdkTypeSources, type UiSdkTypeSources } from "@agent-harness/ui-sdk/Declarations";
import { UI_MODULE_PROBLEM_PREFIX, UI_MODULE_SOURCE_ENTRIES, UI_SDK_DECLARATION_FILE, UI_SDK_DIR_ENV, uiComposerTemplateDir, uiModuleBuildCli, uiModuleTemplateDir, uiSdkIndexSource, uiSdkRoot } from "@agent-harness/ui-sdk/Template";
import { membersOfSdkType, sdkExportNames, sdkHint } from "@agent-harness/ui-sdk/Members";

const composer: UiComposerApi = { sessionId: null, projectId: null, send: async () => {}, draft: "", setDraft() {}, busy: false, stop() {}, model: { id: null, label: null }, attachments: [], addAttachments: async () => {}, removeAttachment() {} };
const chat: UiChatApi = { items: [] as readonly UiChatItem[], openSession() {}, back() {} };
const pane: UiPaneApi = { id: "p", state: { get: () => null, set() {} }, setUrl() {}, setTitle() {}, close() {} };
const store: PluginStore = { get: () => null, set() {}, remove() {} };
const client: ScopedClient = { ns: () => null };
const attachment: UiComposerAttachment = { name: "a", size: 1 };
const host: UiHostObject = { contract: 5, react: {}, jsxRuntime: {}, ui: {} };
const api: UiPluginApi = { composer, chat, pane, contract: 5, client, navigate(_to: string) {}, toast(_message: string) {}, theme: { mode: "light" }, store };
const factory: UiModuleFactory = defineUiModule((_api: UiPluginApi) => null);
const rootFactory: UiModuleFactory = defineRoot((_api: UiPluginApi) => null);
const component: UiComponent = Card;
export function Demo(props: UiModuleProps) { return <Card className="x">{props.api.contract}</Card>; }
const options: BuildUiModuleOptions = { entry: "src/index.tsx", outDir: "." };
const built: Promise<BuildUiModuleResult> = buildUiModule(options);
const builtCli: Promise<string[]> = buildAndTypecheckUiModule(".", { bun: "bun" });
const declarations: string = uiSdkDeclarations();
const sources: UiSdkTypeSources = uiSdkTypeSources();
const names: readonly string[] = [...UI_SDK_COMPONENTS, ...sdkExportNames(), ...(membersOfSdkType("UiPluginApi") ?? [])];
const hint: string | null = sdkHint("x");
const constants: readonly [string, string, string, readonly string[], string, string] = [UI_BUN_ENV, resolveUiBunExecutable(), UI_SDK_DIR_ENV, UI_MODULE_SOURCE_ENTRIES, UI_MODULE_PROBLEM_PREFIX, UI_SDK_DECLARATION_FILE];
const paths: readonly string[] = [uiSdkRoot(), uiModuleTemplateDir(), uiComposerTemplateDir(), uiSdkIndexSource(), uiModuleBuildCli()];
export const used = [api, attachment, host, factory, rootFactory, component, built, builtCli, declarations, sources, names, hint, constants, paths] as const;
`,
    );
    writeFileSync(
      join(fixture, "tsconfig.json"),
      `${JSON.stringify({
        compilerOptions: {
          target: "ESNext",
          module: "ESNext",
          moduleResolution: "Bundler",
          jsx: "react-jsx",
          lib: ["ESNext", "DOM"],
          types: [],
          strict: true,
          skipLibCheck: true,
          noEmit: true,
        },
        include: ["consumer.tsx"],
      }, null, 2)}\n`,
    );
    const typecheck = runBun(fixture, [TSC_BIN, "--noEmit", "-p", "tsconfig.json"], offlineEnv(fixture));
    const output = `${typecheck.stdout}${typecheck.stderr}`.trim();
    expect(output, output).toBe("");
    expect(typecheck.status).toBe(0);
  }, 60_000);

  test("templates build and typecheck offline with the released Bun build CLI and host React identity", () => {
    const fixture = makeFixture();
    const sdkDir = join(fixture, "node_modules", PACKAGE_SCOPE, "ui-sdk");
    const env = offlineEnv(fixture);
    expect(existsSync(join(fixture, "node_modules", ".bin"))).toBe(false);

    const cases = [
      { template: "module", hooks: 1, textarea: false },
      { template: "composer", hooks: 0, textarea: true },
    ] as const;
    for (const { template, hooks, textarea } of cases) {
      const folder = join(fixture, "plugins", template);
      cpSync(join(releaseDir, "templates", template), folder, { recursive: true });
      const buildCli = join(sdkDir, "src", "BuildCli.ts");
      const built = runBun(folder, [buildCli, folder], env);
      expect(built.status, `${built.stdout}\n${built.stderr}`).toBe(0);
      expect(built.stdout).not.toContain("problem:");
      const modulePath = join(folder, "module.js");
      expect(existsSync(modulePath)).toBe(true);
      const text = readFileSync(modulePath, "utf8");
      expect(text).toContain("__AGENT_HARNESS_UI__");
      expect(text).toMatch(/__AGENT_HARNESS_UI__\.ui\./);
      expect(text).toMatch(/__AGENT_HARNESS_UI__\.jsxRuntime\./);
      expect(text).not.toMatch(/node:|\bBun\.|ReactCurrentDispatcher|Invalid hook call|__TAURI_INTERNALS__/);
      expect(Buffer.byteLength(text)).toBeLessThan(30_000);

      const probe = join(fixture, `probe-${template}.ts`);
      writeFileSync(
        probe,
        `const url = process.argv[2]!;
const hostButton = (props: unknown) => ({ host: "Button", props });
const hostTextarea = (props: unknown) => ({ host: "Textarea", props });
let hookCalls = 0;
const host = {
  contract: 6,
  react: { useState: (initial: unknown) => { hookCalls += 1; return [initial, () => {}] as [unknown, (next: unknown) => void]; } },
  jsxRuntime: {
    Fragment: Symbol.for("fragment"),
    jsx: (type: unknown, props: unknown) => ({ type, props }),
    jsxs: (type: unknown, props: unknown) => ({ type, props }),
  },
  ui: { Button: hostButton, Textarea: hostTextarea },
};
(globalThis as Record<string, unknown>).__AGENT_HARNESS_UI__ = host;
const mod = await import(url) as { default: (api: unknown) => unknown };
const api = {
  contract: 6,
  client: {},
  navigate() {},
  toast() {},
  theme: { mode: "light" },
  store: { get: () => null, set() {}, remove() {} },
  composer: {
    sessionId: "s1",
    projectId: null,
    send: async () => {},
    draft: "hello",
    setDraft() {},
    busy: false,
    stop() {},
    model: { id: null, label: null },
    attachments: [],
    addAttachments: async () => {},
    removeAttachment() {},
  },
};
const factory = mod.default;
const component = factory(api);
const tree = typeof component === "function" ? (component as () => unknown)() : component;
function findHost(node: unknown, target: unknown): boolean {
  if (node === null || typeof node !== "object") return false;
  if ((node as { type?: unknown }).type === target) return true;
  const props = (node as { props?: Record<string, unknown> }).props ?? {};
  const children = props.children;
  if (Array.isArray(children)) return children.some((child) => findHost(child, target));
  return findHost(children, target);
}
console.log(JSON.stringify({ hookCalls, button: findHost(tree, hostButton), textarea: findHost(tree, hostTextarea) }));
`,
      );
      const executed = runBun(fixture, [probe, pathToFileURL(modulePath).href], env);
      expect(executed.stderr).toBe("");
      expect(executed.status).toBe(0);
      expect(JSON.parse(executed.stdout)).toEqual({ hookCalls: hooks, button: true, textarea });
    }

    const broken = join(fixture, "plugins", "broken");
    cpSync(join(releaseDir, "templates", "module"), broken, { recursive: true });
    writeFileSync(
      join(broken, "src", "index.tsx"),
      `import { defineUiModule } from "@agent-harness/ui-sdk";\nexport default defineUiModule((api) => { api.notAMember(); return null; });\n`,
    );
    const failed = runBun(broken, [join(sdkDir, "src", "BuildCli.ts"), broken], env);
    expect(failed.status).toBe(1);
    expect(failed.stdout).toContain("problem: typecheck");
    expect(failed.stdout).toContain("error TS2339");
    expect(failed.stdout).toContain("available on UiPluginApi");
  }, 60_000);

  test("the released build CLI fails clearly when the local TypeScript compiler is missing", () => {
    const fixture = makeFixture({ typescript: false });
    const sdkDir = join(fixture, "node_modules", PACKAGE_SCOPE, "ui-sdk");
    expect(existsSync(join(fixture, "node_modules", ".bin"))).toBe(false);
    expect(existsSync(join(fixture, "node_modules", "typescript"))).toBe(false);
    const folder = join(fixture, "plugins", "module");
    cpSync(join(releaseDir, "templates", "module"), folder, { recursive: true });
    const result = runBun(folder, [join(sdkDir, "src", "BuildCli.ts"), folder], offlineEnv(fixture));
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("problem: typescript compiler is missing");
    expect(result.stdout).toContain("install the declared typescript dependency");
    expect(result.stdout).not.toContain("downloaded and extracted");
  }, 60_000);
});
