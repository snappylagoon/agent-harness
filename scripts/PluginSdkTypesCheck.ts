import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import { CORDIS, runRelease, SDK_NAME } from "./PluginSdkRelease";

const TSC_BIN = resolve("node_modules/typescript/bin/tsc");
const TSC_TIMEOUT_MS = 60_000;

const CONSUMERS = [
  { name: "clock", source: "packages/plugin-clock/src" },
  { name: "projects", source: "packages/plugin-projects/src" },
  { name: "agents", source: "packages/plugin-agents/src" },
  { name: "commands", source: "packages/plugin-commands/src" },
  { name: "prompts", source: "packages/plugin-prompts/src" },
  { name: "skills", source: "packages/plugin-skills/src" },
  { name: "auth", source: "packages/plugin-auth/src" },
  { name: "secrets", source: "packages/plugin-secrets/src" },
  { name: "storage", source: "packages/plugin-storage/src" },
  { name: "models", source: "packages/plugin-models/src" },
  { name: "trace", source: "packages/plugin-trace/src" },
  { name: "harnesses", source: "packages/plugin-harnesses/src" },
  { name: "code-graph", source: "packages/plugin-code-graph/src" },
  { name: "issue-gate", source: "packages/plugin-issue-gate/src" },
  { name: "extractors", source: "packages/plugin-extractors/src" },
  { name: "providers", source: "packages/plugin-providers/src" },
  { name: "seams", source: "packages/plugin-seams/src" },
  { name: "data", source: "packages/plugin-data/src" },
  { name: "tools", source: "packages/plugin-tools/src" },
  { name: "agent", source: "packages/plugin-agent/src" },
  { name: "mcp", source: "packages/plugin-mcp/src" },
  { name: "script-tools", source: "packages/plugin-script-tools/src" },
  { name: "ui", source: "packages/plugin-ui/src" },
  { name: "marketplace", source: "packages/plugin-marketplace/src" },
  { name: "council", source: "packages/plugin-council/src" },
  { name: "task-board", source: "packages/plugin-task-board/src" },
  { name: "browser-tools", source: "packages/plugin-browser-tools/src" },
  { name: "capability-sample", source: "packages/plugin-capability-sample/src" },
  { name: "code-review", source: "packages/plugin-code-review/src" },
  { name: "computer-tools", source: "packages/plugin-computer-tools/src" },
  { name: "computer-use-dictation", source: "packages/plugin-computer-use-dictation/src" },
  { name: "dictation", source: "packages/plugin-dictation/src" },
  { name: "notes-data", source: "packages/plugin-notes-data/src" },
] as const;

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

  const cordisPeer = resolve("node_modules", CORDIS);
  const fflate = resolve("node_modules", "fflate");
  const zod = resolve("node_modules", "zod");
  const ajv = resolve("node_modules", "ajv");
  const mcpSdk = resolve("node_modules", "@modelcontextprotocol", "sdk");
  const extractorModules = resolve("packages/plugin-extractors/node_modules");
  const unpdf = existsSync(resolve(extractorModules, "unpdf")) ? resolve(extractorModules, "unpdf") : installedModule("unpdf");
  const fastXmlParser = existsSync(resolve(extractorModules, "fast-xml-parser")) ? resolve(extractorModules, "fast-xml-parser") : installedModule("fast-xml-parser");
  const modelsPackage = JSON.parse(readFileSync("packages/plugin-models/package.json", "utf8")) as { dependencies?: Record<string, string> };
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
  for (const entry of CONSUMERS) {
    const source = resolve(entry.source);
    if (!existsSync(source)) {
      log(`missing consumer source ${entry.source}`);
      continue;
    }
    cpSync(source, join(srcDir, entry.name), { recursive: true });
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
  for (const entry of CONSUMERS) {
    if (!existsSync(join(srcDir, entry.name))) {
      const message = `missing copied source for ${entry.name}`;
      log(message);
      consumers.push({ name: entry.name, ok: false, lines: [message] });
      continue;
    }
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

  const ok = consumers.length === CONSUMERS.length && consumers.every((entry) => entry.ok);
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
