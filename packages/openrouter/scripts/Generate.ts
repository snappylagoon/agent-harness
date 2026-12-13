// Generates src/generated from the vendored, pruned OpenRouter spec.
//   bun packages/openrouter/scripts/Generate.ts
//
// Steps (each with a timeout, a hung step prints STALE: <step> and exits non-zero):
//   1. read spec/openapi.pruned.json, hash it (line endings normalised, so the hash is the same on every checkout)
//   2. PostProcess.prepareSpec: request/response rules on the spec (open enums, nullable, strictness)
//   3. @hey-api/openapi-ts (zod plugin) in a child process with the TypeScript 5.9 shim (scripts/TsLegacy.ts)
//   4. PostProcess.finalizeZod, header comment, names map; LF endings, stable order
//
// Library use: generateTo(outDir) writes the two files into outDir (the guard test and Check.ts use it).
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { finalizeZod, prepareSpec, type SpecStats } from "./PostProcess.ts";

const PACKAGE_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SPEC_PATH = join(PACKAGE_DIR, "spec", "openapi.pruned.json");
export const GENERATED_DIR = join(PACKAGE_DIR, "src", "generated");
const GENERATOR_TIMEOUT_MS = 120_000;

function log(message: string): void {
  console.log(`[openrouter:generate] ${message}`);
}

function generatorVersion(): string {
  const pkgPath = join(PACKAGE_DIR, "node_modules", "@hey-api", "openapi-ts", "package.json");
  return (JSON.parse(readFileSync(pkgPath, "utf8")) as { version: string }).version;
}

async function runRaw(specPath: string, rawDir: string): Promise<void> {
  const child = Bun.spawn(
    [process.execPath, "--preload", join(PACKAGE_DIR, "scripts", "TsLegacy.ts"), join(PACKAGE_DIR, "scripts", "RawRun.ts")],
    { cwd: PACKAGE_DIR, stdout: "pipe", stderr: "pipe", env: { ...process.env, OPENROUTER_GEN_INPUT: specPath, OPENROUTER_GEN_OUTPUT: rawDir } },
  );
  let stale = false;
  const timer = setTimeout(() => {
    stale = true;
    child.kill();
  }, GENERATOR_TIMEOUT_MS);
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  clearTimeout(timer);
  if (stale) throw new Error(`STALE: openapi-ts generator (no result after ${GENERATOR_TIMEOUT_MS / 1000}s)`);
  if (code !== 0) throw new Error(`openapi-ts failed with exit code ${code}\n${out}\n${err}`);
}

/** Hey-api names an export `z` + the schema name without underscores; the map makes the link explicit. */
function nameMap(schemaNames: string[], moduleText: string): Record<string, string> {
  const exports = new Map<string, string>();
  for (const match of moduleText.matchAll(/^export const (z[A-Za-z0-9]*) = /gm)) {
    exports.set((match[1] as string).toLowerCase(), match[1] as string);
  }
  const map: Record<string, string> = {};
  for (const name of [...schemaNames].sort()) {
    const exportName = exports.get(`z${name.replaceAll("_", "")}`.toLowerCase());
    if (exportName === undefined) throw new Error(`no generated export for spec schema ${name}`);
    map[name] = exportName;
  }
  return map;
}

function header(sha: string, version: string, stats: SpecStats, collapsed: number): string {
  const lines = [
    "// GENERATED FILE, do not edit. Run `bun run openrouter:generate`.",
    `// Source: packages/openrouter/spec/openapi.pruned.json, sha256 ${sha}`,
    `// Generator: @hey-api/openapi-ts ${version} (zod plugin, compatibilityVersion 4), then scripts/PostProcess.ts`,
    "//",
    "// Rules applied (see PostProcess.ts for the reasoning):",
    "//   request-only schemas  : closed enums, additionalProperties:false is z.strictObject",
    "//   response-side schemas : open enums (enum or any value of the base type), unknown keys are stripped",
    "//   all schemas           : nullable:true accepts null; X.and(z.unknown()) collapsed to X",
    "//",
    "//   schemas             request-only ................. " + stats.requestOnlySchemas,
    "//                       response-side ................ " + stats.responseSideSchemas,
    "//   enums               closed (request-only) ........ " + stats.enumsClosed,
    "//                       opened (response-side) ....... " + stats.enumsOpened,
    "//   additionalProperties:false  strictObject ......... " + stats.strictObjects,
    "//                       stripping object ............. " + stats.strippedObjects,
    "//   nullable:true made nullable ...................... " + stats.nullableFixed,
    "//   .and(z.unknown()) collapsed ...................... " + collapsed,
    "",
  ];
  return lines.join("\n");
}

export async function generateTo(outDir: string): Promise<void> {
  const started = Date.now();
  const step = (message: string) => log(`${((Date.now() - started) / 1000).toFixed(1)}s ${message}`);

  const specText = readFileSync(SPEC_PATH, "utf8").replace(/\r\n/g, "\n");
  const sha = createHash("sha256").update(specText).digest("hex");
  const prepared = prepareSpec(JSON.parse(specText) as Record<string, unknown>);
  step(`spec read, sha256 ${sha.slice(0, 12)}, prepared`);

  const work = mkdtempSync(join(tmpdir(), "openrouter-gen-"));
  try {
    const preparedPath = join(work, "spec.json");
    writeFileSync(preparedPath, JSON.stringify(prepared.spec));
    await runRaw(preparedPath, join(work, "raw"));
    step("generator done");

    const raw = readFileSync(join(work, "raw", "zod.gen.ts"), "utf8");
    const finalized = finalizeZod(raw);
    const body = finalized.text.replace(/^\/\/ This file is auto-generated by @hey-api\/openapi-ts\n+/, "");
    const zodText = `${header(sha, generatorVersion(), prepared.stats, finalized.collapsed)}\n${body}`.replace(/\n*$/, "\n");

    const schemaNames = Object.keys(((JSON.parse(specText) as { components: { schemas: object } }).components.schemas));
    const names = nameMap(schemaNames, zodText);
    const namesText = [
      "// GENERATED FILE, do not edit. Spec schema name -> name of its exported Zod schema.",
      `// Source: packages/openrouter/spec/openapi.pruned.json, sha256 ${sha}`,
      "export const schemaExportNames = {",
      ...Object.entries(names).map(([name, exportName]) => `  ${JSON.stringify(name)}: ${JSON.stringify(exportName)},`),
      "} as const;",
      "",
    ].join("\n");

    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, "zod.gen.ts"), zodText);
    writeFileSync(join(outDir, "names.gen.ts"), namesText);
    const s = prepared.stats;
    step(`wrote zod.gen.ts (${zodText.length} bytes) and names.gen.ts (${Object.keys(names).length} names)`);
    log(`request-only ${s.requestOnlySchemas}, response-side ${s.responseSideSchemas}; enums closed ${s.enumsClosed}, opened ${s.enumsOpened}; objects strict ${s.strictObjects}, stripping ${s.strippedObjects}; nullable fixed ${s.nullableFixed}; collapsed ${finalized.collapsed}`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  try {
    await generateTo(GENERATED_DIR);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
