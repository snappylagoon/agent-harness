import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { sdkBuildInputProblems } from "./PluginSdkIsolation";

import { CORDIS, SDK_DECLARATION_FILE, sdkDeclarations } from "./PluginSdkDeclarations";

export { CORDIS } from "./PluginSdkDeclarations";

export const SDK_ENTRY = "packages/plugin-sdk/src/index.ts";
export const SDK_OUT = "dist/plugin-sdk";
export const SDK_NAME = "@agent-harness/plugin-sdk";

export { sdkBuildInputProblems } from "./PluginSdkIsolation";

type BuildMetafile = { readonly inputs?: Readonly<Record<string, unknown>> };

/** Read the actual Bun.build metafile inputs and reject host runtimes before release. */
export function sdkBuildInputProblemsFromMetafile(metafile: BuildMetafile | undefined): string[] {
  if (metafile?.inputs === undefined) {
    return ["Bun.build produced no metafile inputs; SDK isolation cannot be verified"];
  }
  return sdkBuildInputProblems(Object.keys(metafile.inputs).map(path => resolve(path)));
}

export async function bundleSdk(): Promise<string> {
  const result = await Bun.build({
    entrypoints: [resolve(SDK_ENTRY)],
    target: "bun",
    format: "esm",
    // The host owns the one Cordis runtime: keep it external so the SDK never
    // ships a second copy. Everything else (kernel's definePlugin, core's clock)
    // is inlined, so the artifact is one file a consumer can link without the
    // `repo` condition and without resolving the private workspace packages.
    define: { SDK_MODULES_ONLY: "true" },
    external: [CORDIS],
    metafile: true,
  });
  if (!result.success || result.outputs.length === 0) {
    throw new Error(`bundle of ${SDK_ENTRY} failed: ${result.logs.map((log) => log.message).join("; ")}`);
  }
  if (result.outputs.length !== 1) {
    throw new Error(`bundle of ${SDK_ENTRY} produced ${result.outputs.length} outputs, expected one JS output`);
  }
  const problems = sdkBuildInputProblemsFromMetafile((result as unknown as { metafile?: BuildMetafile }).metafile);
  if (problems.length > 0) {
    throw new Error(`SDK isolation failed; expose narrow authoring exports or inject the host runtime:\n${problems.map((problem) => " - " + problem).join("\n")}`);
  }
  return await result.outputs[0]!.text();
}

export function sdkPackageManifest(): string {
  return `${JSON.stringify({
    name: SDK_NAME,
    version: JSON.parse(readFileSync("packages/plugin-sdk/package.json", "utf8")).version,
    type: "module",
    // `types` resolves the self-contained declarations, `default` the bundled
    // runtime, so both a type-checking and a runtime consumer read the package
    // through its single public entry.
    exports: { ".": { types: `./${SDK_DECLARATION_FILE}`, default: "./index.js" } },
    dependencies: { "@types/react": "19.3.3" },
    peerDependencies: { [CORDIS]: "^4.1.0", zod: "^4.6.7", "@modelcontextprotocol/sdk": "^1.32.2" },
  }, null, 2)}\n`;
}

export async function runRelease(out: string, log: (line: string) => void = console.log): Promise<void> {
  const started = Date.now();
  const stamp = (step: string): void => log(`[${((Date.now() - started) / 1000).toFixed(1)}s] ${step}`);
  stamp(`bundle ${SDK_ENTRY}`);
  const text = await bundleSdk();
  const dir = resolve(out);
  mkdirSync(dir, { recursive: true });
  stamp(`write index.js`);
  writeFileSync(join(dir, "index.js"), text);
  stamp(`write ${SDK_DECLARATION_FILE}`);
  writeFileSync(join(dir, SDK_DECLARATION_FILE), sdkDeclarations(undefined, stamp));
  stamp(`write package.json`);
  writeFileSync(join(dir, "package.json"), sdkPackageManifest());
  stamp(`done -> ${relative(process.cwd(), dir) || "."}`);
}

async function main(): Promise<void> {
  const out = process.argv[2] ?? SDK_OUT;
  await runRelease(out);
}

if (import.meta.main) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
