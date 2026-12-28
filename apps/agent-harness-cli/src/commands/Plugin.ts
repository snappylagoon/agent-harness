import { createHash } from "node:crypto";
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, rmdirSync, statSync, watch, writeFileSync } from "node:fs";
import type { FSWatcher } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";

import { lintManifest, lintPlugin } from "@agent-harness/plugin-lint";
import type { Diagnostic } from "@agent-harness/plugin-lint";

import { UsageError } from "../Args";
import { flag } from "../Command";
import type { Command, Context } from "../Command";
import { EXIT } from "../Exit";
import { renderPairs } from "../Format";
import { VERSION } from "../Version";
import { releaseLayout, runRelease } from "./PluginPackaging";
import type { ReleasePlan } from "./PluginPackaging";
import { GrantStatus, bootHarness, canonicalCapability, formatCapability, hostVersionSatisfies, loadPluginManifest, parseCapability } from "./PluginRuntime";
import type { IKernel } from "./PluginRuntime";

const PLUGIN_ID = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const PLUGIN_VERSION = "0.1.0";
const PLUGIN_DESCRIPTION = "A minimal external Agent Harness plugin.";

type ScaffoldFile = { readonly path: string; readonly content: string };

const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

function derivedTitle(id: string): string {
  return id
    .split("-")
    .filter((word) => word.length > 0)
    .map((word) => `${word.charAt(0).toUpperCase()}${word.slice(1)}`)
    .join(" ");
}

function entrySource(id: string): string {
  return [
    "// Minimal external plugin: the default export is the plugin definition.",
    "// Once @agent-harness/plugin-sdk is installed, wrap this definition with",
    "// definePlugin from that package's public root entry.",
    "export default {",
    `  name: "${id}",`,
    "  capabilities: [],",
    "  apply() {},",
    "};",
    "",
  ].join("\n");
}

function scaffoldFiles(id: string, title: string): readonly ScaffoldFile[] {
  return [
    {
      path: "package.json",
      content: json({
        name: `plugin-${id}`,
        version: PLUGIN_VERSION,
        description: PLUGIN_DESCRIPTION,
        type: "module",
        private: true,
        exports: { ".": "./src/index.ts" },
        scripts: { typecheck: "tsc --noEmit" },
        peerDependencies: { "@agent-harness/plugin-sdk": "^0.1.0", "@deepseek-ai/cordis": "^4.1.0" },
        devDependencies: { "@types/bun": "^1.4.5", typescript: "^7.0.2" },
      }),
    },
    {
      path: "plugin.json",
      content: json({
        id,
        title,
        description: PLUGIN_DESCRIPTION,
        version: PLUGIN_VERSION,
        category: "other",
        experimental: false,
        capabilities: [],
        entry: "src/index.ts",
      }),
    },
    { path: "src/index.ts", content: entrySource(id) },
    {
      path: "tsconfig.json",
      content: json({
        compilerOptions: {
          target: "ESNext",
          module: "Preserve",
          moduleResolution: "bundler",
          lib: ["ESNext"],
          strict: true,
          noEmit: true,
          skipLibCheck: true,
          allowImportingTsExtensions: true,
        },
        include: ["src"],
      }),
    },
  ];
}

function destinationProblem(target: string): string | null {
  let stat;
  try {
    stat = lstatSync(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return null;
    }
    throw error;
  }
  if (stat.isSymbolicLink()) {
    return `"${target}" is a symbolic link; choose an empty destination folder`;
  }
  if (!stat.isDirectory()) {
    return `"${target}" exists and is not a folder; choose an empty destination, nothing is overwritten`;
  }
  const entries = readdirSync(target);
  if (entries.length > 0) {
    return `"${target}" is not empty (${entries.length} ${entries.length === 1 ? "entry" : "entries"}); choose an empty destination, nothing is overwritten`;
  }
  return null;
}

function formatDiagnostic(diagnostic: Diagnostic): string {
  const where = diagnostic.file === "" ? "" : `${diagnostic.file}:${diagnostic.line} `;
  const specifier = diagnostic.specifier === "" ? "" : `${diagnostic.specifier} `;
  const owner = diagnostic.owner === "" ? "" : `[${diagnostic.owner}] `;
  return `${where}${diagnostic.rule} ${specifier}${owner}${diagnostic.fix}`.trimEnd();
}

type Validation = {
  readonly ok: boolean;
  readonly folder: string;
  readonly hostVersion: string;
  readonly sdkVersion: string;
  readonly diagnostics: readonly Diagnostic[];
};

const VERSION_FLAGS = [
  flag("host-version", "string", "Host version to check min_host_version against (default: this CLI's version)", { value: "<version>" }),
  flag("sdk-version", "string", "Version of @agent-harness/plugin-sdk to check the peer range against (default: this CLI's version)", { value: "<version>" }),
];

function existingFolder(raw: string): string {
  const folder = resolve(raw);
  if (!existsSync(folder) || !statSync(folder).isDirectory()) {
    throw new UsageError(`"${folder}" is not a folder`);
  }
  return folder;
}

function validateFolder(folder: string, hostVersion: string, sdkVersion: string): Validation {
  const manifestDiagnostics = lintManifest(folder, hostVersion, sdkVersion);
  const packageUnreadable = manifestDiagnostics.some((diagnostic) => diagnostic.rule === "package-missing" || diagnostic.rule === "package-json" || diagnostic.rule === "package-name");
  let pluginDiagnostics: Diagnostic[] = [];
  if (!packageUnreadable) {
    try {
      pluginDiagnostics = lintPlugin(folder);
    } catch (error) {
      throw new Error(`plugin lint could not read ${folder}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  const diagnostics = [...manifestDiagnostics, ...pluginDiagnostics];
  return { ok: diagnostics.length === 0, folder, hostVersion, sdkVersion, diagnostics };
}

function validationText(result: Validation): string {
  const header = renderPairs([
    ["ok", result.ok],
    ["folder", result.folder],
    ["host version", result.hostVersion],
    ["sdk version", result.sdkVersion],
  ]);
  if (result.ok) {
    return `${header}\n${result.folder}: no findings`;
  }
  return [header, `${result.diagnostics.length} ${result.diagnostics.length === 1 ? "finding" : "findings"}:`, ...result.diagnostics.map((diagnostic) => `  - ${formatDiagnostic(diagnostic)}`)].join("\n");
}

function safeText(value: string, max: number): string {
  const cleaned = value.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").replace(/\s+/g, " ").trim();
  return cleaned.length <= max ? cleaned : `${cleaned.slice(0, Math.max(0, max - 3))}...`;
}

function pathInside(parent: string, child: string): boolean {
  const rel = relative(resolve(parent), resolve(child));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function ensureDirectory(path: string): string[] {
  const created: string[] = [];
  let current = resolve(path);
  while (!existsSync(current)) {
    created.unshift(current);
    const parent = dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }
  if (!statSync(current).isDirectory()) {
    throw new UsageError(`"${current}" exists and is not a folder; choose another --out`);
  }
  for (const dir of created) {
    mkdirSync(dir);
  }
  return created;
}

function cleanupEmptyDirectories(dirs: readonly string[]): void {
  for (const dir of [...dirs].reverse()) {
    try {
      rmdirSync(dir);
    } catch {
    }
  }
}

function publishStagedRelease(staged: string, releaseDir: string, out: string, id: string): void {
  if (!existsSync(releaseDir)) {
    renameSync(staged, releaseDir);
    return;
  }
  const backupParent = mkdtempSync(join(out, ".agh-plugin-old-"));
  const backup = join(backupParent, id);
  let moved = false;
  try {
    renameSync(releaseDir, backup);
    moved = true;
    renameSync(staged, releaseDir);
    rmSync(backupParent, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  } catch (error) {
    if (moved && !existsSync(releaseDir) && existsSync(backup)) {
      try {
        renameSync(backup, releaseDir);
      } catch {
      }
    }
    throw error;
  } finally {
    if (existsSync(backupParent)) {
      try {
        rmSync(backupParent, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
      } catch {
      }
    }
  }
}

async function withTimeout<T>(work: Promise<T>, seconds: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`STALE: ${label} after ${seconds}s`)), seconds * 1000);
      }),
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

async function withoutProcessOutput<T>(work: () => Promise<T>): Promise<T> {
  const stdout = process.stdout as { write: unknown };
  const stderr = process.stderr as { write: unknown };
  const originalOut = stdout.write;
  const originalErr = stderr.write;
  const sink = (..._args: unknown[]): boolean => true;
  const consoleMethods = ["log", "info", "warn", "error", "debug", "dir", "trace"] as const;
  const originalConsole = consoleMethods.map((name) => [name, console[name]] as const);
  stdout.write = sink;
  stderr.write = sink;
  for (const name of consoleMethods) {
    console[name] = (() => undefined) as typeof console[typeof name];
  }
  try {
    return await work();
  } finally {
    stdout.write = originalOut;
    stderr.write = originalErr;
    for (const [name, method] of originalConsole) {
      console[name] = method as typeof console[typeof name];
    }
  }
}

function createPlugin(ctx: Context): { folder: string; id: string; title: string; files: string[] } {
  const target = resolve(ctx.args[0]!);
  const id = basename(target);
  if (!PLUGIN_ID.test(id)) {
    throw new UsageError(`"${id}" is not a plugin id: use lowercase letters, digits and single hyphens (for example my-plugin)`);
  }
  const requestedTitle = ctx.flags.string("title");
  const title = (requestedTitle === undefined ? derivedTitle(id) : requestedTitle).trim();
  if (title === "" || /[\r\n]/.test(title)) {
    throw new UsageError("--title must be a non-empty single line");
  }
  const problem = destinationProblem(target);
  if (problem !== null) {
    throw new UsageError(problem);
  }
  const parent = dirname(target);
  if (!existsSync(parent) || !statSync(parent).isDirectory()) {
    throw new UsageError(`the parent folder "${parent}" does not exist: create the parent folder first`);
  }
  const files = scaffoldFiles(id, title);
  const createdFiles: string[] = [];
  const createdDirs: string[] = [];
  let createdRoot = false;
  try {
    if (!existsSync(target)) {
      mkdirSync(target);
      createdRoot = true;
    }
    for (const file of files) {
      const full = join(target, file.path);
      const folder = dirname(full);
      if (folder !== target && !existsSync(folder)) {
        mkdirSync(folder);
        createdDirs.push(folder);
      }
      writeFileSync(full, file.content, { encoding: "utf8", flag: "wx" });
      createdFiles.push(full);
    }
  } catch (error) {
    for (const file of createdFiles.reverse()) {
      rmSync(file, { force: true });
    }
    for (const folder of createdDirs.reverse()) {
      try {
        rmdirSync(folder);
      } catch {
      }
    }
    if (createdRoot) {
      try {
        rmdirSync(target);
      } catch {
      }
    }
    throw new UsageError(`cannot create the plugin in "${target}": ${error instanceof Error ? error.message : String(error)}`);
  }
  return { folder: target, id, title, files: files.map((file) => file.path) };
}

const create: Command = {
  path: ["plugin", "create"],
  summary: "Scaffold a minimal external SDK plugin in an empty destination, offline (no installs, no overwrites)",
  usage: "<folder>",
  min: 1,
  max: 1,
  client: false,
  flags: [flag("title", "string", "Display title of the plugin (default: derived from the folder id)", { value: "<title>" })],
  examples: ["agha plugin create ./my-plugin", "agha plugin create ./my-plugin --title \"My Plugin\""],
  async run(ctx) {
    const made = createPlugin(ctx);
    ctx.print(made, () =>
      [
        `made ${made.folder}`,
        renderPairs([
          ["id", made.id],
          ["title", made.title],
          ["files", made.files.join(", ")],
        ]),
        `next: agha plugin validate ${made.folder}`,
      ].join("\n"),
    );
    return EXIT.ok;
  },
};

const validate: Command = {
  path: ["plugin", "validate"],
  summary: "Validate a plugin folder offline with the existing plugin lint: manifest, imports, exports and config",
  usage: "[<folder>]",
  min: 0,
  max: 1,
  client: false,
  flags: [...VERSION_FLAGS],
  examples: ["agha plugin validate", "agha plugin validate ./my-plugin --host-version 0.1.0 --sdk-version 0.1.0"],
  async run(ctx) {
    const folder = existingFolder(ctx.args[0] ?? ".");
    const result = validateFolder(folder, ctx.flags.string("host-version") ?? VERSION, ctx.flags.string("sdk-version") ?? VERSION);
    ctx.print(result, () => validationText(result));
    return result.ok ? EXIT.ok : EXIT.failure;
  },
};

const HASH_LINE = /^([0-9a-f]{64})  (.+)$/;

function releasePlanOf(folder: string): ReleasePlan {
  try {
    return releaseLayout(folder);
  } catch (error) {
    throw new Error(safeText(error instanceof Error ? error.message : String(error), 400));
  }
}

const GRANT_FLAG = flag("grant", "list", "Consent once to a capability this plugin declares for this disposable run (repeatable; default closed)", { value: "<capability>" });

function capabilityWire(wire: string): string | undefined {
  const parsed = parseCapability(wire);
  if (!parsed.ok) {
    return undefined;
  }
  return formatCapability({ ...parsed, name: canonicalCapability(parsed.name) });
}

function declaredCapabilitiesOf(plan: ReleasePlan): ReadonlySet<string> {
  const out = new Set<string>();
  for (const wire of plan.manifest.capabilities) {
    const canonical = capabilityWire(wire);
    if (canonical !== undefined) {
      out.add(canonical);
    }
  }
  return out;
}

function consentGrants(ctx: Context, plan: ReleasePlan): ReadonlySet<string> {
  const declared = declaredCapabilitiesOf(plan);
  const consented = new Set<string>();
  for (const raw of ctx.flags.list("grant")) {
    const canonical = capabilityWire(raw);
    if (canonical === undefined) {
      throw new UsageError(`--grant "${raw}" is not a valid capability; see the plugin capability names`);
    }
    if (!declared.has(canonical)) {
      throw new UsageError(`--grant "${raw}" is not declared by plugin "${plan.id}" in plugin.json; only a capability the plugin declares can be granted`);
    }
    consented.add(canonical);
  }
  return consented;
}

function disposableGrants(planId: string, declared: ReadonlySet<string>, consented: ReadonlySet<string>, purpose: "test" | "dev") {
  const grantedAt = Date.now();
  return {
    get(owner: string, bundleHash: string, capability: string) {
      if (owner !== planId) {
        return null;
      }
      const canonical = capabilityWire(capability);
      if (canonical === undefined || !declared.has(canonical) || !consented.has(canonical)) {
        return null;
      }
      return {
        status: GrantStatus.Granted,
        bundleHash,
        grantedBy: `cli:plugin-${purpose}`,
        grantedAt,
        expiresAt: null,
        requestId: capability,
      };
    },
  };
}

function pluginEntryOf(folder: string, plan: ReleasePlan): { readonly entryFile: string; readonly entry: string } {
  const entryFile = resolve(folder, plan.entrySource);
  if (!existsSync(entryFile) || !statSync(entryFile).isFile()) {
    throw new UsageError(`the entry "${plan.entrySource}" of ${folder} is not a file`);
  }
  return { entryFile, entry: relative(folder, entryFile).replaceAll("\\", "/") };
}

function timeoutSecondsOf(ctx: Context): number {
  const value = ctx.flags.number("timeout") ?? 120;
  if (!Number.isFinite(value) || value <= 0) {
    throw new UsageError("--timeout must be a positive number of seconds");
  }
  return value;
}

type BuiltFile = { readonly name: string; readonly sha256: string };

type BuildResult = {
  readonly ok: boolean;
  readonly folder: string;
  readonly id: string;
  readonly out: string;
  readonly files: readonly BuiltFile[];
  readonly error?: string;
};

const build: Command = {
  path: ["plugin", "build"],
  summary: "Validate then build a plugin release folder from an external project folder with the existing release implementation",
  usage: "[<folder>]",
  min: 0,
  max: 1,
  client: false,
  flags: [
    ...VERSION_FLAGS,
    flag("out", "string", "Base output folder; the release goes to <out>/<id> (default: <folder>/dist/plugins)", { value: "<dir>" }),
    flag("timeout", "number", "Seconds before the build is reported stale (default: 120)", { value: "<n>" }),
  ],
  examples: ["agha plugin build", "agha plugin build ./my-plugin --out ./dist"],
  async run(ctx) {
    const folder = existingFolder(ctx.args[0] ?? ".");
    const validation = validateFolder(folder, ctx.flags.string("host-version") ?? VERSION, ctx.flags.string("sdk-version") ?? VERSION);
    if (!validation.ok) {
      ctx.print(validation, () => validationText(validation));
      return EXIT.failure;
    }
    const plan = releasePlanOf(folder);
    const outFlag = ctx.flags.string("out");
    const out = outFlag === undefined ? join(folder, "dist", "plugins") : resolve(outFlag);
    const releaseDir = resolve(out, plan.id);
    if (releaseDir === folder || pathInside(releaseDir, folder)) {
      throw new UsageError(`the release folder "${releaseDir}" would be or contain the plugin source folder "${folder}"; choose another --out`);
    }
    for (const existing of [out, releaseDir]) {
      if (!existsSync(existing)) {
        continue;
      }
      const stat = lstatSync(existing);
      if (stat.isSymbolicLink()) {
        throw new UsageError(`"${existing}" is a symbolic link; choose a real output folder`);
      }
      if (!stat.isDirectory()) {
        throw new UsageError(`"${existing}" exists and is not a folder; choose another --out`);
      }
    }
    const timeoutSeconds = timeoutSecondsOf(ctx);
    let createdDirs: string[] = [];
    let staging = "";
    const files: BuiltFile[] = [];
    try {
      createdDirs = ensureDirectory(out);
      staging = mkdtempSync(join(out, ".agh-plugin-build-"));
      await withTimeout(
        runRelease({ folder, out: staging, dryRun: false, timeoutSeconds }, (line) => {
          const match = HASH_LINE.exec(line);
          if (match !== null) {
            files.push({ name: match[2]!, sha256: match[1]! });
          }
        }),
        timeoutSeconds,
        "plugin build",
      );
      const staged = join(staging, plan.id);
      if (!existsSync(staged) || !statSync(staged).isDirectory()) {
        throw new Error("the release build produced no plugin folder");
      }
      publishStagedRelease(staged, releaseDir, out, plan.id);
      const result: BuildResult = { ok: true, folder, id: plan.id, out: releaseDir, files };
      ctx.print(result, () =>
        [
          `built ${plan.id} -> ${releaseDir}`,
          "files:",
          ...files.map((file) => `  ${file.sha256}  ${file.name}`),
          `next: agha plugin test ${folder}`,
        ].join("\n"),
      );
      return EXIT.ok;
    } catch (error) {
      cleanupEmptyDirectories(createdDirs);
      const message = safeText(error instanceof Error ? error.message : String(error), 400);
      const result: BuildResult = { ok: false, folder, id: plan.id, out: releaseDir, files: [], error: message };
      ctx.print(result, () => `build failed: ${message}`);
      return EXIT.failure;
    } finally {
      if (staging !== "") {
        rmSync(staging, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
      }
    }
  },
};

type TestResult = {
  readonly ok: boolean;
  readonly folder: string;
  readonly id: string;
  readonly entry: string;
  readonly status: string;
  readonly provides: readonly string[];
  readonly grants: readonly string[];
  readonly disposed: boolean;
  readonly error?: string;
};

function testResultText(result: TestResult): string {
  return [
    renderPairs([
      ["ok", result.ok],
      ["id", result.id],
      ["folder", result.folder],
      ["entry", result.entry],
      ["status", result.status],
      ["provides", result.provides.join(", ") || "none"],
      ["grants", result.grants.join(", ") || "none"],
      ["disposed", result.disposed],
    ]),
    ...(result.error === undefined ? [] : [`error: ${result.error}`]),
  ].join("\n");
}

const testCommand: Command = {
  path: ["plugin", "test"],
  summary: "Validate a plugin, then mount it in a disposable kernel and dispose it cleanly (runs local code; capabilities default closed)",
  usage: "[<folder>]",
  min: 0,
  max: 1,
  client: false,
  flags: [...VERSION_FLAGS, GRANT_FLAG],
  examples: ["agha plugin test", "agha plugin test ./my-plugin", "agha plugin test ./my-plugin --grant contribute_tools"],
  async run(ctx) {
    const folder = existingFolder(ctx.args[0] ?? ".");
    const validation = validateFolder(folder, ctx.flags.string("host-version") ?? VERSION, ctx.flags.string("sdk-version") ?? VERSION);
    if (!validation.ok) {
      ctx.print(validation, () => validationText(validation));
      return EXIT.failure;
    }
    const plan = releasePlanOf(folder);
    const declared = declaredCapabilitiesOf(plan);
    const consented = consentGrants(ctx, plan);
    const { entryFile, entry } = pluginEntryOf(folder, plan);
    let kernel: IKernel | undefined;
    let status = "failed";
    let provides: string[] = [];
    let errorText: string | undefined;
    let disposed = true;
    try {
      await withoutProcessOutput(async () => {
        try {
          kernel = await bootHarness({
            safeMode: false,
            plugins: [{ id: plan.id, module: entryFile }],
            grants: disposableGrants(plan.id, declared, consented, "test"),
          });
          const row = kernel.snapshot().plugins.find((plugin) => plugin.id === plan.id);
          if (row === undefined) {
            errorText = "the disposable kernel reported no plugin row";
          } else {
            status = row.status;
            provides = [...row.provides];
            if (row.error !== undefined) {
              errorText = row.error;
            }
          }
        } catch (error) {
          errorText = error instanceof Error ? error.message : String(error);
        }
        if (kernel !== undefined) {
          try {
            await kernel.dispose();
            disposed = kernel.snapshot().plugins.length === 0;
            if (!disposed) {
              errorText = errorText ?? "the disposable kernel still reports mounted plugins after dispose";
            }
          } catch (error) {
            disposed = false;
            errorText = errorText ?? (error instanceof Error ? error.message : String(error));
          }
        }
      });
    } catch (error) {
      errorText = errorText ?? (error instanceof Error ? error.message : String(error));
    }
    const ok = status === "active" && disposed && errorText === undefined;
    const result: TestResult = {
      ok,
      folder,
      id: plan.id,
      entry,
      status,
      provides,
      grants: [...consented].sort(),
      disposed,
      ...(errorText === undefined ? {} : { error: safeText(errorText, 240) }),
    };
    ctx.print(result, () => testResultText(result));
    return ok ? EXIT.ok : EXIT.failure;
  },
};

const DEV_DEBOUNCE_MS = 150;

function isIgnoredPluginDevPath(filename: string | null | undefined): boolean {
  if (filename === null || filename === undefined || filename === "") {
    return false;
  }
  const parts = filename.replaceAll("\\", "/").replace(/^\.\//, "").split("/").filter((part) => part !== "");
  if (parts.length === 0) {
    return false;
  }
  const ignored = new Set(["node_modules", ".git", "dist", "build", "out", "coverage", ".next", ".turbo", ".cache"]);
  return parts.some((part) => ignored.has(part) || part.startsWith(".agh-"));
}

type DevEvent =
  | { readonly time: string; readonly kind: "started"; readonly id: string; readonly status: string; readonly provides: readonly string[]; readonly grants: readonly string[] }
  | { readonly time: string; readonly kind: "reloaded"; readonly id: string; readonly status: "applied" | "unchanged"; readonly swaps: number; readonly ms: number }
  | { readonly time: string; readonly kind: "rolled-back" | "failed"; readonly id: string; readonly error: string }
  | { readonly time: string; readonly kind: "refused"; readonly id: string; readonly diagnostics: readonly Diagnostic[] };

function devTime(): string {
  return new Date().toISOString().slice(11, 19);
}

function devHuman(event: DevEvent): string {
  switch (event.kind) {
    case "started":
      return `[${event.time}] started ${event.id} (${event.status})`;
    case "reloaded":
      return `[${event.time}] reloaded ${event.id} (${event.status}, ${event.swaps} swaps)`;
    case "rolled-back":
      return `[${event.time}] reload rolled back ${event.id}: ${event.error}`;
    case "failed":
      return `[${event.time}] reload failed ${event.id}: ${event.error}`;
    case "refused":
      return `[${event.time}] refused ${event.id}: ${event.diagnostics.length} ${event.diagnostics.length === 1 ? "finding" : "findings"}`;
  }
}

const devCommand: Command = {
  path: ["plugin", "dev"],
  summary: "Watch a plugin and reload it in a disposable kernel (runs local code; capabilities default closed; Ctrl+C stops)",
  usage: "[<folder>]",
  min: 0,
  max: 1,
  client: false,
  flags: [...VERSION_FLAGS, GRANT_FLAG],
  examples: ["agha plugin dev", "agha plugin dev ./my-plugin --grant contribute_tools"],
  async run(ctx) {
    const folder = existingFolder(ctx.args[0] ?? ".");
    const hostVersion = ctx.flags.string("host-version") ?? VERSION;
    const sdkVersion = ctx.flags.string("sdk-version") ?? VERSION;
    const validation = validateFolder(folder, hostVersion, sdkVersion);
    if (!validation.ok) {
      ctx.print(validation, () => validationText(validation));
      return EXIT.failure;
    }
    const plan = releasePlanOf(folder);
    const declared = declaredCapabilitiesOf(plan);
    const consented = consentGrants(ctx, plan);
    const grants = [...consented].sort();
    const { entryFile, entry } = pluginEntryOf(folder, plan);
    let kernel: IKernel;
    try {
      kernel = await withoutProcessOutput(() =>
        bootHarness({
          safeMode: false,
          plugins: [{ id: plan.id, module: entryFile }],
          grants: disposableGrants(plan.id, declared, consented, "dev"),
        }),
      );
    } catch (error) {
      const result: TestResult = {
        ok: false,
        folder,
        id: plan.id,
        entry,
        status: "failed",
        provides: [],
        grants,
        disposed: true,
        error: safeText(error instanceof Error ? error.message : String(error), 240),
      };
      ctx.print(result, () => testResultText(result));
      return EXIT.failure;
    }
    const initial = kernel.snapshot().plugins.find((plugin) => plugin.id === plan.id);
    const initialStatus = initial?.status ?? "failed";
    const initialError = initial?.error;
    if (initialStatus !== "active" || initialError !== undefined) {
      let disposed = true;
      try {
        await withoutProcessOutput(() => kernel.dispose());
        disposed = kernel.snapshot().plugins.length === 0;
      } catch {
        disposed = false;
      }
      const result: TestResult = {
        ok: false,
        folder,
        id: plan.id,
        entry,
        status: initialStatus,
        provides: [...(initial?.provides ?? [])],
        grants,
        disposed,
        ...(initialError === undefined ? {} : { error: safeText(initialError, 240) }),
      };
      ctx.print(result, () => testResultText(result));
      return EXIT.failure;
    }
    const emit = (event: DevEvent): void => {
      ctx.io.stdout(`${ctx.json ? JSON.stringify(event) : devHuman(event)}\n`);
    };
    emit({ time: devTime(), kind: "started", id: plan.id, status: initialStatus, provides: [...(initial?.provides ?? [])], grants });
    const watchers: FSWatcher[] = [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    type DrainState = { readonly phase: "idle" } | { readonly phase: "draining"; readonly next: string | null };
    let state: DrainState = { phase: "idle" };
    const reloadOnce = async (): Promise<void> => {
      if (ctx.io.signal?.aborted === true) {
        return;
      }
      const current = validateFolder(folder, hostVersion, sdkVersion);
      if (!current.ok) {
        emit({ time: devTime(), kind: "refused", id: plan.id, diagnostics: current.diagnostics });
        return;
      }
      let result;
      try {
        result = await withoutProcessOutput(() => kernel.reload(plan.id));
      } catch (error) {
        emit({ time: devTime(), kind: "failed", id: plan.id, error: safeText(error instanceof Error ? error.message : String(error), 240) });
        return;
      }
      if (result.status === "applied" || result.status === "unchanged") {
        emit({ time: devTime(), kind: "reloaded", id: plan.id, status: result.status, swaps: result.swaps, ms: result.ms });
      } else {
        emit({
          time: devTime(),
          kind: result.status === "rolled-back" ? "rolled-back" : "failed",
          id: plan.id,
          error: safeText(result.error ?? result.status, 240),
        });
      }
    };
    const drain = async (first: string): Promise<void> => {
      if (state.phase === "draining") {
        state = { phase: "draining", next: first };
        return;
      }
      state = { phase: "draining", next: first };
      try {
        while (state.phase === "draining" && state.next !== null && ctx.io.signal?.aborted !== true) {
          state = { phase: "draining", next: null };
          await reloadOnce();
        }
      } finally {
        state = { phase: "idle" };
      }
    };
    const schedule = (filename: string | null | undefined): void => {
      if (isIgnoredPluginDevPath(filename)) {
        return;
      }
      clearTimeout(timer);
      timer = setTimeout(() => void drain(filename ?? ""), DEV_DEBOUNCE_MS);
    };
    const addWatcher = (target: string, prefix = ""): void => {
      if (!existsSync(target)) {
        return;
      }
      const onEvent = (_event: string, filename: string | Buffer | null): void => {
        const name = typeof filename === "string" && filename !== "" ? `${prefix}${filename.replaceAll("\\", "/")}` : `${prefix}.`;
        schedule(name);
      };
      try {
        if (statSync(target).isDirectory()) {
          watchers.push(watch(target, { recursive: true }, onEvent));
        } else {
          watchers.push(watch(target, (_event, filename) => schedule(`${prefix}${typeof filename === "string" && filename !== "" ? filename.replaceAll("\\", "/") : basename(target)}`)));
        }
      } catch {
        try {
          watchers.push(watch(target, onEvent));
        } catch {
        }
      }
    };
    try {
      try {
        watchers.push(watch(folder, { recursive: true }, (_event, filename) => schedule(typeof filename === "string" && filename !== "" ? filename.replaceAll("\\", "/") : ".")));
      } catch {
        addWatcher(join(folder, "plugin.json"), "plugin.json");
        addWatcher(join(folder, "package.json"), "package.json");
        if (existsSync(join(folder, "src"))) {
          addWatcher(join(folder, "src"), "src/");
        } else {
          addWatcher(folder);
        }
      }
      await new Promise<void>((done) => {
        const signal = ctx.io.signal;
        if (signal === undefined) {
          return;
        }
        if (signal.aborted) {
          done();
        } else {
          signal.addEventListener("abort", () => done(), { once: true });
        }
      });
      return EXIT.interrupted;
    } finally {
      clearTimeout(timer);
      for (const watcher of watchers.splice(0)) {
        watcher.close();
      }
      try {
        await withoutProcessOutput(() => kernel.dispose());
      } catch (error) {
        ctx.note(`plugin dev cleanup: ${safeText(error instanceof Error ? error.message : String(error), 160)}`);
      }
    }
  },
};

const INSTALL_MARKER = ".agh-install.json";
const INSTALL_MARKER_SCHEMA = 1;

type InstallProblem = { readonly rule: string; readonly message: string };
type InstalledFile = { readonly name: string; readonly bytes: number; readonly sha256: string };

type InstallResult = {
  readonly ok: boolean;
  readonly package: string;
  readonly dest: string;
  readonly folder?: string;
  readonly id?: string;
  readonly version?: string;
  readonly entry?: string;
  readonly module?: string;
  readonly files?: readonly InstalledFile[];
  readonly problems?: readonly InstallProblem[];
};

type UninstallResult = {
  readonly ok: boolean;
  readonly id: string;
  readonly folder: string;
  readonly removed: boolean;
  readonly error?: string;
};

function safePackageRelative(rel: string): string | undefined {
  if (rel === "" || rel.includes("\0") || rel.includes("\\") || isAbsolute(rel) || /^[A-Za-z]:/.test(rel)) {
    return undefined;
  }
  const normalized = rel.startsWith("./") ? rel.slice(2) : rel;
  if (normalized === "") {
    return undefined;
  }
  const parts = normalized.split("/");
  return parts.every((part) => part !== "" && part !== "." && part !== "..") ? normalized : undefined;
}

function messageOfError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function packageFilesOf(root: string): { readonly files: readonly string[]; readonly problems: readonly InstallProblem[] } {
  const files: string[] = [];
  const problems: InstallProblem[] = [];
  const walk = (dir: string, prefix: string): void => {
    let entries: { readonly name: string; isDirectory(): boolean; isFile(): boolean; isSymbolicLink(): boolean }[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch (error) {
      problems.push({ rule: "package-unreadable", message: `${prefix === "" ? "." : prefix}: ${safeText(messageOfError(error), 200)}` });
      return;
    }
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      const rel = safePackageRelative(prefix === "" ? entry.name : `${prefix}/${entry.name}`);
      if (rel === undefined) {
        problems.push({ rule: "path-escape", message: `unsafe package path "${prefix}/${entry.name}"` });
        continue;
      }
      if (entry.isSymbolicLink()) {
        problems.push({ rule: "symlink-refused", message: `"${rel}" is a symbolic link; a local package may contain only regular files and folders` });
        continue;
      }
      if (entry.isDirectory()) {
        walk(join(dir, entry.name), rel);
        continue;
      }
      if (!entry.isFile()) {
        problems.push({ rule: "unsupported-file", message: `"${rel}" is not a regular file` });
        continue;
      }
      if (rel === INSTALL_MARKER) {
        problems.push({ rule: "reserved-file", message: `the package contains the reserved install marker ${INSTALL_MARKER}` });
        continue;
      }
      files.push(rel);
    }
  };
  walk(resolve(root), "");
  return { files, problems };
}

function validateReleasePackage(packageDir: string, hostVersion: string): {
  readonly id?: string;
  readonly version?: string;
  readonly entry?: string;
  readonly problems: readonly InstallProblem[];
} {
  const problems: InstallProblem[] = [];
  if (!existsSync(join(packageDir, "plugin.json"))) {
    problems.push({ rule: "manifest-missing", message: "a built release folder needs plugin.json; run agha plugin build first" });
    return { problems };
  }
  if (existsSync(join(packageDir, "package.json"))) {
    problems.push({ rule: "not-a-built-release", message: "the folder contains package.json; install a built release folder (run agha plugin build) instead of a source project" });
  }
  const loaded = loadPluginManifest(packageDir);
  if (!loaded.ok) {
    for (const error of loaded.errors) {
      problems.push({ rule: "manifest-invalid", message: `${error.path}: ${error.message}` });
    }
    return { problems };
  }
  const manifest = loaded.manifest;
  if (manifest.minHostVersion !== undefined && !hostVersionSatisfies(hostVersion, manifest.minHostVersion)) {
    problems.push({ rule: "host-incompatible", message: `requires host ${manifest.minHostVersion} or newer; this CLI is ${hostVersion}` });
  }
  let entry: string | undefined;
  if (manifest.entry === undefined) {
    if (manifest.entries !== undefined && Object.keys(manifest.entries).length > 0) {
      problems.push({ rule: "multi-entry-unsupported", message: "local install currently supports a single-entry build (plugin.json entry); a multi-entry release needs an entry selection" });
    } else {
      problems.push({ rule: "entry-missing", message: "plugin.json has no entry; build the package with agha plugin build" });
    }
  } else {
    const safe = safePackageRelative(manifest.entry);
    if (safe === undefined) {
      problems.push({ rule: "entry-escape", message: `entry "${manifest.entry}" must be a relative path inside the package` });
    } else {
      const entryPath = resolve(packageDir, safe);
      if (!pathInside(packageDir, entryPath)) {
        problems.push({ rule: "entry-escape", message: `entry "${manifest.entry}" leaves the package folder` });
      } else {
        try {
          const stat = lstatSync(entryPath);
          if (stat.isSymbolicLink()) {
            problems.push({ rule: "symlink-refused", message: `entry "${safe}" is a symbolic link` });
          } else if (!stat.isFile()) {
            problems.push({ rule: "entry-missing", message: `entry "${safe}" is not a file` });
          } else {
            entry = safe;
          }
        } catch {
          problems.push({ rule: "entry-missing", message: `entry "${safe}" does not exist` });
        }
      }
    }
  }
  const collected = packageFilesOf(packageDir);
  problems.push(...collected.problems);
  if (entry !== undefined && !collected.files.includes(entry)) {
    problems.push({ rule: "entry-missing", message: `entry "${entry}" was not found among the package files` });
  }
  return { id: manifest.id, version: manifest.version, ...(entry === undefined ? {} : { entry }), problems };
}

function installResultText(result: InstallResult): string {
  if (!result.ok) {
    const lines = [
      renderPairs([
        ["ok", false],
        ["package", result.package],
        ["dest", result.dest],
      ]),
      ...(result.problems ?? []).map((problem) => `  - ${problem.rule}: ${problem.message}`),
    ];
    return lines.join("\n");
  }
  return [
    `installed ${result.id} ${result.version} -> ${result.folder}`,
    renderPairs([
      ["module", result.module],
      ["entry", result.entry],
    ]),
    "files:",
    ...(result.files ?? []).map((file) => `  ${file.sha256}  ${file.name}`),
    `activate: add this row to a user plugins file: { id: "${result.id}", module: ${JSON.stringify(result.module)} }`,
    `remove: remove that row, then run agha plugin uninstall ${result.id} --dest ${JSON.stringify(result.dest)}`,
  ].join("\n");
}

const installCommand: Command = {
  path: ["plugin", "install"],
  summary: "Install a built local plugin release folder into an explicit destination, offline (no config, grants or trust change)",
  usage: "<package> --dest <dir>",
  min: 1,
  max: 1,
  client: false,
  flags: [
    flag("dest", "string", "Explicit destination base folder; the package is installed to <dest>/<id> (required)", { value: "<dir>" }),
    flag("host-version", "string", "Host version to check min_host_version against (default: this CLI's version)", { value: "<version>" }),
  ],
  examples: ["agha plugin install ./my-plugin/dist/plugins/hello --dest ./plugins"],
  async run(ctx) {
    const packageDir = existingFolder(ctx.args[0]!);
    if (lstatSync(packageDir).isSymbolicLink()) {
      throw new UsageError(`"${packageDir}" is a symbolic link; pass a real package folder`);
    }
    const destFlag = ctx.flags.string("dest");
    if (destFlag === undefined || destFlag.trim() === "") {
      throw new UsageError("plugin install needs --dest <dir>: an explicit destination folder (no user config is read or written)");
    }
    const dest = resolve(destFlag);
    const hostVersion = ctx.flags.string("host-version") ?? VERSION;
    const validation = validateReleasePackage(packageDir, hostVersion);
    if (validation.problems.length > 0 || validation.id === undefined || validation.entry === undefined || validation.version === undefined) {
      const result: InstallResult = { ok: false, package: packageDir, dest, ...(validation.id === undefined ? {} : { id: validation.id }), problems: validation.problems };
      ctx.print(result, () => installResultText(result));
      return EXIT.failure;
    }
    const releaseDir = resolve(dest, validation.id);
    if (releaseDir === packageDir || pathInside(releaseDir, packageDir) || pathInside(packageDir, releaseDir)) {
      throw new UsageError(`destination "${releaseDir}" must be outside the package folder "${packageDir}"`);
    }
    for (const existing of [dest, releaseDir]) {
      if (!existsSync(existing)) {
        continue;
      }
      const stat = lstatSync(existing);
      if (stat.isSymbolicLink()) {
        throw new UsageError(`"${existing}" is a symbolic link; choose a real destination folder`);
      }
      if (!stat.isDirectory()) {
        throw new UsageError(`"${existing}" exists and is not a folder; choose another --dest`);
      }
      if (existing === releaseDir) {
        throw new UsageError(`"${releaseDir}" already exists; refusing to overwrite an installed plugin folder`);
      }
    }
    const collected = packageFilesOf(packageDir);
    let createdDirs: string[] = [];
    let staging = "";
    const installedFiles: InstalledFile[] = [];
    const marker = {
      schema: INSTALL_MARKER_SCHEMA,
      id: validation.id,
      version: validation.version,
      entry: validation.entry,
      files: installedFiles,
    };
    try {
      createdDirs = ensureDirectory(dest);
      staging = mkdtempSync(join(dest, ".agh-plugin-install-"));
      for (const name of collected.files) {
        const from = join(packageDir, name);
        const to = join(staging, name);
        const stat = lstatSync(from);
        if (stat.isSymbolicLink() || !stat.isFile()) {
          throw new UsageError(`"${name}" changed while installing; refusing to copy a non-regular file`);
        }
        mkdirSync(dirname(to), { recursive: true });
        copyFileSync(from, to);
        const bytes = readFileSync(to);
        installedFiles.push({ name, bytes: bytes.byteLength, sha256: createHash("sha256").update(bytes).digest("hex") });
      }
      const copiedEntry = lstatSync(join(staging, validation.entry));
      if (copiedEntry.isSymbolicLink() || !copiedEntry.isFile()) {
        throw new UsageError(`entry "${validation.entry}" was not copied as a regular file`);
      }
      writeFileSync(join(staging, INSTALL_MARKER), `${JSON.stringify(marker, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
      if (existsSync(releaseDir)) {
        throw new UsageError(`"${releaseDir}" already exists; refusing to overwrite an installed plugin folder`);
      }
      renameSync(staging, releaseDir);
      staging = "";
      const result: InstallResult = {
        ok: true,
        package: packageDir,
        dest,
        folder: releaseDir,
        id: validation.id,
        version: validation.version,
        entry: validation.entry,
        module: join(releaseDir, validation.entry),
        files: installedFiles,
      };
      ctx.print(result, () => installResultText(result));
      return EXIT.ok;
    } catch (error) {
      if (error instanceof UsageError) {
        throw error;
      }
      const message = safeText(messageOfError(error), 400);
      const result: InstallResult = {
        ok: false,
        package: packageDir,
        dest,
        id: validation.id,
        folder: releaseDir,
        problems: [{ rule: "install-failed", message }],
      };
      ctx.print(result, () => installResultText(result));
      return EXIT.failure;
    } finally {
      if (staging !== "") {
        rmSync(staging, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
        cleanupEmptyDirectories(createdDirs);
      }
    }
  },
};

const uninstallCommand: Command = {
  path: ["plugin", "uninstall"],
  summary: "Remove a locally installed plugin package from its explicit destination after checking its install marker and manifest",
  usage: "<id> --dest <dir>",
  min: 1,
  max: 1,
  client: false,
  flags: [flag("dest", "string", "Explicit destination base folder the package was installed to (required)", { value: "<dir>" })],
  examples: ["agha plugin uninstall hello --dest ./plugins"],
  async run(ctx) {
    const id = ctx.args[0]!;
    if (!PLUGIN_ID.test(id)) {
      throw new UsageError(`"${id}" is not a plugin id`);
    }
    const destFlag = ctx.flags.string("dest");
    if (destFlag === undefined || destFlag.trim() === "") {
      throw new UsageError("plugin uninstall needs --dest <dir>: the explicit destination folder used at install");
    }
    const dest = resolve(destFlag);
    if (!existsSync(dest) || lstatSync(dest).isSymbolicLink() || !statSync(dest).isDirectory()) {
      throw new UsageError(`"${dest}" is not a folder`);
    }
    const installedDir = resolve(dest, id);
    if (!pathInside(dest, installedDir)) {
      throw new UsageError(`"${installedDir}" is outside the destination folder`);
    }
    if (!existsSync(installedDir) || lstatSync(installedDir).isSymbolicLink() || !statSync(installedDir).isDirectory()) {
      throw new UsageError(`"${installedDir}" is not an installed plugin folder`);
    }
    const markerFile = join(installedDir, INSTALL_MARKER);
    if (!existsSync(markerFile)) {
      throw new UsageError(`"${installedDir}" has no ${INSTALL_MARKER}; refusing to remove a folder that agha plugin install did not create`);
    }
    let marker: Record<string, unknown>;
    try {
      const parsed = JSON.parse(readFileSync(markerFile, "utf8")) as unknown;
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        throw new Error("marker must be an object");
      }
      marker = parsed as Record<string, unknown>;
    } catch (error) {
      throw new UsageError(`cannot read ${INSTALL_MARKER} in "${installedDir}": ${safeText(messageOfError(error), 200)}`);
    }
    if (marker["schema"] !== INSTALL_MARKER_SCHEMA || marker["id"] !== id || typeof marker["entry"] !== "string" || safePackageRelative(marker["entry"]) === undefined) {
      throw new UsageError(`"${installedDir}" has an invalid install marker; refusing to remove it`);
    }
    const loaded = loadPluginManifest(installedDir);
    if (!loaded.ok || loaded.manifest.id !== id) {
      throw new UsageError(`"${installedDir}" does not contain the manifest of plugin "${id}"; refusing to remove it`);
    }
    try {
      rmSync(installedDir, { recursive: true, force: false, maxRetries: 5, retryDelay: 50 });
    } catch (error) {
      throw new Error(`cannot remove "${installedDir}": ${safeText(messageOfError(error), 300)}`);
    }
    const result: UninstallResult = { ok: true, id, folder: installedDir, removed: true };
    ctx.print(result, () => `removed ${id} from ${installedDir}`);
    return EXIT.ok;
  },
};

export const PLUGIN_WORKFLOW_COMMANDS: readonly Command[] = [create, validate, build, testCommand, devCommand, installCommand, uninstallCommand];
