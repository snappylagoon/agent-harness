import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

import { workspacePackages, type WorkspacePackage } from "./EnsureWorkspace";
import { CORDIS, runRelease, SDK_NAME } from "./PluginSdkRelease";

const TSC_BIN = resolve("node_modules/typescript/bin/tsc");
const TSC_TIMEOUT_MS = 60_000;

const pluginConsumer = (name: string): SdkConsumer => ({ name, packageName: `@agent-harness/plugin-${name}` });

export type SdkConsumer = {
  readonly name: string;
  readonly packageName: string;
};

export type ResolvedSdkConsumer = SdkConsumer & {
  readonly dir: string;
  readonly source: string;
};

export type SdkConsumerResolution = {
  readonly ok: boolean;
  readonly consumers: readonly ResolvedSdkConsumer[];
  readonly problems: readonly string[];
};

export const SDK_CONSUMERS: readonly SdkConsumer[] = [
  pluginConsumer("clock"),
  pluginConsumer("projects"),
  pluginConsumer("agents"),
  pluginConsumer("commands"),
  pluginConsumer("prompts"),
  pluginConsumer("skills"),
  pluginConsumer("auth"),
  pluginConsumer("secrets"),
  pluginConsumer("storage"),
  pluginConsumer("models"),
  pluginConsumer("trace"),
  pluginConsumer("harnesses"),
  pluginConsumer("code-graph"),
  pluginConsumer("issue-gate"),
  pluginConsumer("extractors"),
  pluginConsumer("providers"),
  pluginConsumer("seams"),
  pluginConsumer("data"),
  pluginConsumer("tools"),
  pluginConsumer("agent"),
  pluginConsumer("mcp"),
  pluginConsumer("script-tools"),
  pluginConsumer("ui"),
  pluginConsumer("marketplace"),
  pluginConsumer("council"),
  pluginConsumer("task-board"),
  pluginConsumer("browser-tools"),
  pluginConsumer("capability-sample"),
  pluginConsumer("code-review"),
  pluginConsumer("computer-tools"),
  pluginConsumer("computer-use-dictation"),
  pluginConsumer("dictation"),
  pluginConsumer("notes-data"),
];

function displayPath(root: string, path: string): string {
  return relative(resolve(root), resolve(path)).replaceAll("\\", "/") || ".";
}

/**
 * Resolve each isolated consumer's `src` through its stable workspace manifest
 * name, so a plugin reads the same whether it lives under `packages/plugin-*`
 * or `plugins/*`. Duplicate declarations, duplicate manifest identities and
 * missing packages or sources reject the whole set instead of picking one.
 */
export function resolveSdkConsumers(
  root: string = resolve("."),
  consumers: readonly SdkConsumer[] = SDK_CONSUMERS,
  packages: readonly WorkspacePackage[] = workspacePackages(root),
): SdkConsumerResolution {
  const problems: string[] = [];
  const resolved: ResolvedSdkConsumer[] = [];
  const nameCounts = new Map<string, number>();
  const packageCounts = new Map<string, number>();
  for (const consumer of consumers) {
    nameCounts.set(consumer.name, (nameCounts.get(consumer.name) ?? 0) + 1);
    packageCounts.set(consumer.packageName, (packageCounts.get(consumer.packageName) ?? 0) + 1);
  }
  for (const [name, count] of nameCounts) {
    if (count > 1) problems.push(`duplicate consumer name ${name}`);
  }
  for (const [packageName, count] of packageCounts) {
    if (count > 1) problems.push(`duplicate consumer package ${packageName}`);
  }
  const byPackage = new Map<string, WorkspacePackage[]>();
  for (const pkg of packages) {
    const matching = byPackage.get(pkg.name) ?? [];
    matching.push(pkg);
    byPackage.set(pkg.name, matching);
  }
  for (const consumer of consumers) {
    if ((nameCounts.get(consumer.name) ?? 0) > 1 || (packageCounts.get(consumer.packageName) ?? 0) > 1) {
      continue;
    }
    const matches = byPackage.get(consumer.packageName) ?? [];
    if (matches.length === 0) {
      problems.push(`missing consumer package ${consumer.packageName} (${consumer.name})`);
      continue;
    }
    if (matches.length > 1) {
      const places = matches.map((pkg) => displayPath(root, pkg.dir)).join(", ");
      problems.push(`duplicate consumer package ${consumer.packageName} (${consumer.name}) in ${places}`);
      continue;
    }
    const dir = resolve(matches[0]!.dir);
    const sourceDir = join(dir, "src");
    if (!existsSync(sourceDir)) {
      problems.push(`missing consumer source ${displayPath(root, sourceDir)} (${consumer.name}, ${consumer.packageName})`);
      continue;
    }
    resolved.push({ ...consumer, dir, source: displayPath(root, sourceDir) });
  }
  return { ok: problems.length === 0 && resolved.length === consumers.length, consumers: resolved, problems };
}

export type SdkConsumerVerification = {
  readonly name: string;
  readonly ok: boolean;
  readonly lines: readonly string[];
};

export type SdkTypeVerification = {
  readonly ok: boolean;
  readonly lines: readonly string[];
  readonly cordisPeer: string;
  readonly sdkDir: string;
  readonly consumers: readonly SdkConsumerVerification[];
};

function writeJson(file: string, value: unknown): void {
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

function linkDirectory(target: string, destination: string): void {
  mkdirSync(dirname(destination), { recursive: true });
  symlinkSync(target, destination, "junction");
}

function installedModule(name: string, version?: string): string {
  const direct = resolve("node_modules", name);
  if (existsSync(direct) || version === undefined) {
    return direct;
  }
  return resolve("node_modules", ".bun", `${name.replaceAll("/", "+")}@${version}`, "node_modules", ...name.split("/"));
}

/**
 * The real isolated TypeScript check for the official Clock plugin and the
 * in-tree Wave 2 consumers (Projects, Agents, Commands, Prompts and Skills).
 *
 * It releases the SDK (bundled JS plus the self-contained declarations) into a
 * temporary consumer, links only the host Cordis peer, the installed fflate
 * dependency and the installed standard TypeScript ambient packages, copies the
 * current source trees and assets, and typechecks each consumer with `tsc`. No
 * `repo` condition, no `paths`, and no private `@agent-harness/*` package is on
 * the consumer's module path, so this proves the declarations resolve on their
 * own without shims.
 */
export async function verifySdkTypes(): Promise<SdkTypeVerification> {
  mkdirSync("work", { recursive: true });
  const consumer = mkdtempSync(resolve("work/plugin-sdk-types-"));
  try {
    return await checkTypes(consumer);
  } finally {
    rmSync(consumer, { recursive: true, force: true });
  }
}

async function checkTypes(consumer: string): Promise<SdkTypeVerification> {
  const lines: string[] = [];
  const log = (line: string): void => {
    lines.push(line);
    console.log(line);
  };

  const root = resolve(".");
  const cordisPeer = resolve("node_modules", CORDIS);
  const resolution = resolveSdkConsumers(root);
  if (!resolution.ok) {
    for (const problem of resolution.problems) log(problem);
    return { ok: false, lines, cordisPeer, sdkDir: "", consumers: [] };
  }
  const resolvedConsumer = (name: string): ResolvedSdkConsumer => {
    const consumer = resolution.consumers.find((entry) => entry.name === name);
    if (consumer === undefined) throw new Error(`consumer ${name} was not resolved`);
    return consumer;
  };
  const fflate = resolve("node_modules", "fflate");
  const zod = resolve("node_modules", "zod");
  const ajv = resolve("node_modules", "ajv");
  const mcpSdk = resolve("node_modules", "@modelcontextprotocol", "sdk");
  const extractorModules = join(resolvedConsumer("extractors").dir, "node_modules");
  const unpdf = existsSync(resolve(extractorModules, "unpdf")) ? resolve(extractorModules, "unpdf") : installedModule("unpdf");
  const fastXmlParser = existsSync(resolve(extractorModules, "fast-xml-parser")) ? resolve(extractorModules, "fast-xml-parser") : installedModule("fast-xml-parser");
  const modelsPackage = JSON.parse(readFileSync(join(resolvedConsumer("models").dir, "package.json"), "utf8")) as { dependencies?: Record<string, string> };
  const bedrockVersion = modelsPackage.dependencies?.["@aws-sdk/client-bedrock-runtime"]?.replace(/^[^0-9]*/, "");
  const bedrock = installedModule("@aws-sdk/client-bedrock-runtime", bedrockVersion);
  const typesBun = resolve("node_modules", "@types", "bun");
  const typesNode = resolve("node_modules", "@types", "node");
  const typesReact = resolve("node_modules", "@types", "react");
  const react = resolve("node_modules", "react");
  const missing = ([
    ["Cordis peer", cordisPeer],
    ["fflate dependency", fflate],
    ["zod dependency", zod],
    ["ajv dependency", ajv],
    ["MCP SDK dependency", mcpSdk],
    ["unpdf dependency", unpdf],
    ["fast-xml-parser dependency", fastXmlParser],
    ["AWS Bedrock Runtime dependency", bedrock],
    ["@types/bun", typesBun],
    ["@types/node", typesNode],
    ["@types/react", typesReact],
    ["react", react],
  ] as readonly (readonly [string, string])[]).find(([, path]) => !existsSync(path));
  if (missing !== undefined) {
    log(`missing host dependency ${missing[0]} at ${missing[1]}; install dependencies before this check`);
    return { ok: false, lines, cordisPeer, sdkDir: "", consumers: [] };
  }
  if (!existsSync(TSC_BIN)) {
    log(`missing TypeScript compiler at ${TSC_BIN}; install dependencies before this check`);
    return { ok: false, lines, cordisPeer, sdkDir: "", consumers: [] };
  }

  const nodeModules = join(consumer, "node_modules");
  linkDirectory(cordisPeer, join(nodeModules, CORDIS));
  linkDirectory(fflate, join(nodeModules, "fflate"));
  linkDirectory(zod, join(nodeModules, "zod"));
  linkDirectory(ajv, join(nodeModules, "ajv"));
  linkDirectory(mcpSdk, join(nodeModules, "@modelcontextprotocol", "sdk"));
  linkDirectory(unpdf, join(nodeModules, "unpdf"));
  linkDirectory(fastXmlParser, join(nodeModules, "fast-xml-parser"));
  linkDirectory(bedrock, join(nodeModules, "@aws-sdk", "client-bedrock-runtime"));
  linkDirectory(typesBun, join(nodeModules, "@types", "bun"));
  const bunTypes = join(dirname(dirname(realpathSync(typesBun))), "bun-types");
  if (existsSync(bunTypes)) linkDirectory(bunTypes, join(nodeModules, "bun-types"));
  linkDirectory(typesNode, join(nodeModules, "@types", "node"));
  const undiciTypes = join(dirname(dirname(realpathSync(typesNode))), "undici-types");
  if (existsSync(undiciTypes)) linkDirectory(undiciTypes, join(nodeModules, "undici-types"));
  linkDirectory(typesReact, join(nodeModules, "@types", "react"));
  linkDirectory(react, join(nodeModules, "react"));

  const sdkDir = join(nodeModules, SDK_NAME);
  await runRelease(sdkDir, log);
  log(`released SDK -> ${sdkDir}`);

  const srcDir = join(consumer, "src");
  mkdirSync(srcDir, { recursive: true });
  for (const entry of resolution.consumers) {
    cpSync(join(entry.dir, "src"), join(srcDir, entry.name), { recursive: true });
  }

  const compilerOptions = {
    target: "ESNext",
    module: "Preserve",
    moduleResolution: "bundler",
    jsx: "react-jsx",
    lib: ["ESNext"],
    types: ["bun"],
    strict: true,
    noUncheckedIndexedAccess: true,
    exactOptionalPropertyTypes: false,
    noImplicitOverride: true,
    noFallthroughCasesInSwitch: true,
    verbatimModuleSyntax: true,
    skipLibCheck: true,
    noEmit: true,
    allowImportingTsExtensions: true,
  } as const;

  const consumers: SdkConsumerVerification[] = [];
  for (const entry of resolution.consumers) {
    const config = `tsconfig.${entry.name}.json`;
    writeJson(join(consumer, config), { compilerOptions, include: [`src/${entry.name}`] });
    log(`typecheck isolated ${entry.name} source against ${SDK_NAME} + ${CORDIS}`);
    const run = spawnSync(process.execPath, [TSC_BIN, "--noEmit", "-p", config], {
      cwd: consumer,
      encoding: "utf8",
      timeout: TSC_TIMEOUT_MS,
    });
    const output = `${run.stdout ?? ""}${run.stderr ?? ""}`
      .split(/\r?\n/)
      .map((line) => line.trimEnd())
      .filter((line) => line.trim() !== "");
    for (const line of output) lines.push(line);
    const ok = run.status === 0;
    log(`tsc exit ${run.status}; ${entry.name} type check ${ok ? "PASSED" : "FAILED"}`);
    consumers.push({ name: entry.name, ok, lines: output });
  }

  const ok = resolution.ok && consumers.length === SDK_CONSUMERS.length && consumers.every((entry) => entry.ok);
  return { ok, lines, cordisPeer, sdkDir, consumers };
}

if (import.meta.main) {
  try {
    const result = await verifySdkTypes();
    for (const line of result.lines) console.log(`  ${line}`);
    process.exit(result.ok ? 0 : 1);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
