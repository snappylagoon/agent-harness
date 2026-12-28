import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, rmdirSync, statSync, writeFileSync } from "node:fs";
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
import { GrantStatus, bootHarness } from "./PluginRuntime";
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
  readonly disposed: boolean;
  readonly error?: string;
};

const testCommand: Command = {
  path: ["plugin", "test"],
  summary: "Validate a plugin, then mount it in a disposable kernel and dispose it cleanly",
  usage: "[<folder>]",
  min: 0,
  max: 1,
  client: false,
  flags: [...VERSION_FLAGS],
  examples: ["agha plugin test", "agha plugin test ./my-plugin"],
  async run(ctx) {
    const folder = existingFolder(ctx.args[0] ?? ".");
    const validation = validateFolder(folder, ctx.flags.string("host-version") ?? VERSION, ctx.flags.string("sdk-version") ?? VERSION);
    if (!validation.ok) {
      ctx.print(validation, () => validationText(validation));
      return EXIT.failure;
    }
    const plan = releasePlanOf(folder);
    const entryFile = resolve(folder, plan.entrySource);
    if (!existsSync(entryFile) || !statSync(entryFile).isFile()) {
      throw new UsageError(`the entry "${plan.entrySource}" of ${folder} is not a file`);
    }
    const entry = relative(folder, entryFile).replaceAll("\\", "/");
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
            grants: {
              get: (_owner, bundleHash, capability) => ({
                status: GrantStatus.Granted,
                bundleHash,
                grantedBy: "agha plugin test",
                grantedAt: 1,
                expiresAt: null,
                requestId: capability,
              }),
            },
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
      disposed,
      ...(errorText === undefined ? {} : { error: safeText(errorText, 240) }),
    };
    ctx.print(result, () =>
      [
        renderPairs([
          ["ok", ok],
          ["id", plan.id],
          ["folder", folder],
          ["entry", entry],
          ["status", status],
          ["provides", provides.join(", ") || "none"],
          ["disposed", disposed],
        ]),
        ...(errorText === undefined ? [] : [`error: ${safeText(errorText, 240)}`]),
      ].join("\n"),
    );
    return ok ? EXIT.ok : EXIT.failure;
  },
};

export const PLUGIN_WORKFLOW_COMMANDS: readonly Command[] = [create, validate, build, testCommand];
