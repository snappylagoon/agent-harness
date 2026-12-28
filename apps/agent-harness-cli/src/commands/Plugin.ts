import { existsSync, lstatSync, mkdirSync, readdirSync, rmSync, rmdirSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

import { lintManifest, lintPlugin } from "@agent-harness/plugin-lint";
import type { Diagnostic } from "@agent-harness/plugin-lint";

import { UsageError } from "../Args";
import { flag } from "../Command";
import type { Command, Context } from "../Command";
import { EXIT } from "../Exit";
import { renderPairs } from "../Format";
import { VERSION } from "../Version";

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
  flags: [
    flag("host-version", "string", "Host version to check min_host_version against (default: this CLI's version)", { value: "<version>" }),
    flag("sdk-version", "string", "Version of @agent-harness/plugin-sdk to check the peer range against (default: this CLI's version)", { value: "<version>" }),
  ],
  examples: ["agha plugin validate", "agha plugin validate ./my-plugin --host-version 0.1.0 --sdk-version 0.1.0"],
  async run(ctx) {
    const folder = resolve(ctx.args[0] ?? ".");
    if (!existsSync(folder) || !statSync(folder).isDirectory()) {
      throw new UsageError(`"${folder}" is not a folder`);
    }
    const hostVersion = ctx.flags.string("host-version") ?? VERSION;
    const sdkVersion = ctx.flags.string("sdk-version") ?? VERSION;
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
    const ok = diagnostics.length === 0;
    const result = { ok, folder, hostVersion, sdkVersion, diagnostics };
    ctx.print(result, () => {
      const header = renderPairs([
        ["ok", ok],
        ["folder", folder],
        ["host version", hostVersion],
        ["sdk version", sdkVersion],
      ]);
      if (ok) {
        return `${header}\n${folder}: no findings`;
      }
      return [header, `${diagnostics.length} ${diagnostics.length === 1 ? "finding" : "findings"}:`, ...diagnostics.map((diagnostic) => `  - ${formatDiagnostic(diagnostic)}`)].join("\n");
    });
    return ok ? EXIT.ok : EXIT.failure;
  },
};

export const PLUGIN_WORKFLOW_COMMANDS: readonly Command[] = [create, validate];
