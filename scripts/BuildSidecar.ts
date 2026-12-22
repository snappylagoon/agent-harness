import { existsSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { WORKERS } from "../packages/core/src/Workers";
import { gitBuildId, givenBuildId } from "../apps/agent-harness-api/src/Version";
import { publishSwapFile, swapDigest } from "./selfedit/SwapFiles";
import { SwapArtifactKind, scriptBundleManifestSchema } from "./selfedit/Artifacts";
import { antigravityBuildRuntime } from "../packages/harnesses/src/acp/AntigravityRuntime";
import { codexBuildRuntime } from "../packages/harnesses/src/codex/Runtime";
import { writeGeneratedLocalModules } from "./LocalModules";

const ROOT = resolve(import.meta.dir, "..");
const args = process.argv.slice(2);
const flag = (name: string): boolean => args.includes(name);
const values = (name: string): string[] => args.flatMap((a, i) => (a === name ? [args[i + 1]!] : []));
const workerFiles = [...(flag("--registered-workers") ? WORKERS.map((w) => join(ROOT, w.source)) : []), ...values("--worker")].map((w) => resolve(w));
const positional = args.filter((a, i) => !a.startsWith("--") && !["--worker", "--target", "--build-id"].includes(args[i - 1] ?? ""));
const [entry, outfile] = positional;
if (entry === undefined || outfile === undefined) {
  console.error("usage: bun scripts/BuildSidecar.ts <entry.ts> <out> [--minify] [--sourcemap] [--registered-workers] [--worker <file.ts>]... [--target bun-<os>-<arch>]");
  process.exit(2);
}
const hostOs = process.platform === "win32" ? "windows" : process.platform;
const target = (values("--target")[0] ?? `bun-${hostOs}-${process.arch}`) as NonNullable<Bun.CompileBuildOptions["target"]>;

function libsqlTriple(bunTarget: string): string {
  const [, os, arch, variant] = bunTarget.split("-");
  if (os === "windows") return `win32-${arch}-msvc`;
  if (os === "linux") return `linux-${arch}-${variant === "musl" ? "musl" : "gnu"}`;
  return `${os}-${arch}`;
}

function addonPath(triple: string): string {
  const store = join(ROOT, "node_modules/.bun");
  const dir = existsSync(store) ? readdirSync(store).find((d) => d.startsWith(`@libsql+${triple}@`)) : undefined;
  const candidates = [
    ...(dir === undefined ? [] : [join(store, dir, "node_modules/@libsql", triple, "index.node")]),
    join(ROOT, "node_modules/@libsql", triple, "index.node"),
  ];
  const found = candidates.find((c) => existsSync(c));
  if (found === undefined) {
    throw new Error(`no @libsql/${triple} addon installed (another platform's package is fetched only on that platform; install it to cross-build)`);
  }
  return found.replaceAll("\\", "/");
}

const addon = addonPath(libsqlTriple(target));
const scripted = flag("--script");
if (scripted && (!outfile.endsWith(".js") || target !== `bun-${hostOs}-${process.arch}`)) throw new Error("script build requires one local .js entry for this machine's target");
const started = performance.now();
const givenId = values("--build-id")[0];
const buildId = givenId === undefined ? gitBuildId(ROOT) : givenBuildId(givenId);
console.log(`building ${entry} -> ${outfile} for ${target}${flag("--minify") ? " (minified)" : ""}`);
const localModulesStub = resolve(ROOT, "apps/agent-harness-api/src/LocalModules.ts").replaceAll("\\", "/");
const generatedLocalModules = writeGeneratedLocalModules(ROOT, process.env);
const bundle = (entrypoints: string[], entryName: string): Promise<Bun.BuildOutput> => Bun.build({
  entrypoints,
  naming: { entry: entryName, asset: "assets/[name]-[hash].[ext]" },
  ...(scripted ? { target: "bun" as const, outdir: dirname(resolve(outfile)) } : { compile: { target, outfile: resolve(outfile) } }),
  ...(flag("--record-inputs") ? { metafile: true } : {}),
  minify: flag("--minify"),
  sourcemap: flag("--sourcemap") ? "inline" : "none",
  define: { __ANTIGRAVITY_RUNTIME__: JSON.stringify(scripted ? antigravityBuildRuntime() : null), __CODEX_RUNTIME__: JSON.stringify(scripted ? codexBuildRuntime() : null), __BUILD_ID__: JSON.stringify(buildId), __DEV_PORT__: JSON.stringify(scripted && /^\d{1,5}$/.test(process.env["AGENT_HARNESS_DEV_PORT"] ?? "") ? process.env["AGENT_HARNESS_DEV_PORT"] : ""), __DEV_AWS__: JSON.stringify(scripted && (process.env["AGENT_HARNESS_DEV_AWS_PROFILE"] ?? "") !== "" ? `${process.env["AGENT_HARNESS_DEV_AWS_PROFILE"]}\n${process.env["USERPROFILE"] ?? ""}` : ""), __DEFAULT_AGENT_MODEL__: JSON.stringify(scripted && (process.env["AGENT_HARNESS_DEFAULT_AGENT_MODEL"] ?? "") !== "" ? process.env["AGENT_HARNESS_DEFAULT_AGENT_MODEL"] : ""), __OPERATION_MODELS__: JSON.stringify(scripted && (process.env["AGENT_HARNESS_OPERATION_MODELS"] ?? "") !== "" ? process.env["AGENT_HARNESS_OPERATION_MODELS"] : "") },
  external: ["playwright-core"],
  plugins: [
    {
      name: "local-modules",
      setup(build) {
        if (generatedLocalModules === null) return;
        build.onResolve({ filter: /(^|[\\/])LocalModules(\.ts)?$/ }, ({ path, importer }) => {
          const target = resolve(importer === "" ? ROOT : dirname(importer), path).replaceAll("\\", "/");
          return target === localModulesStub || target === localModulesStub.slice(0, -3) ? { path: generatedLocalModules } : undefined;
        });
      },
    },
    {
      name: "libsql-literal-require",
      setup(build) {
        build.onLoad({ filter: /libsql.index[.]js$/ }, async ({ path }) => {
          const source = await Bun.file(path).text();
          const needle = "return require(`@libsql/${target}`);";
          if (!source.includes(needle)) return undefined;
          return { contents: source.replace(needle, `return require(${JSON.stringify(addon)});`), loader: "js" };
        });
      },
    },
  ],
});
const passes = scripted
  ? [await bundle([resolve(entry)], basename(outfile)), ...(workerFiles.length > 0 ? [await bundle(workerFiles, "[name].[ext]")] : [])]
  : [await bundle([resolve(entry), ...workerFiles], "[name].[ext]")];
for (const pass of passes) {
  if (!pass.success) {
    for (const log of pass.logs) console.error(String(log));
    process.exit(1);
  }
}
const result = { outputs: [...new Map(passes.flatMap((pass) => pass.outputs).map((output) => [resolve(output.path), output])).values()] };
if (scripted) {
  const root = dirname(resolve(outfile));
  if (flag("--record-inputs")) {
    const bootstrap = await Bun.build({ entrypoints: [import.meta.path], target: "bun", external: ["playwright-core"], metafile: true, throw: false });
    const inputs = [...passes, bootstrap].map(pass => (pass as Bun.BuildOutput & { metafile?: { inputs?: Record<string, unknown> } }).metafile?.inputs);
    const paths = bootstrap.success && inputs.every(Boolean) ? [addon, ...inputs.flatMap(one => Object.keys(one ?? {}))] : null;
    writeFileSync(join(root, ".build-inputs.json"), JSON.stringify(paths));
  }
  const files = result.outputs.map(output => {
    const path = resolve(output.path), name = relative(root, path).replaceAll("\\", "/");
    if (isAbsolute(name) || name.startsWith("..") || !statSync(path).isFile()) throw new Error("script asset escaped output");
    return { path: name, digest: swapDigest(path), bytes: statSync(path).size };
  });
  const entry = files.find(file => file.path === basename(outfile));
  const assets = files.filter(file => file !== entry);
  if (!entry || assets.length > 32 || assets.some(file => file.bytes > 64 * 1024 * 1024)) throw new Error("script asset closure exceeds supported bounds");
  publishSwapFile(`${resolve(outfile)}.manifest.json`, JSON.stringify(scriptBundleManifestSchema.parse({ version: 1, tier: SwapArtifactKind.TrustedBunScript, buildId,
    runtime: { program: process.execPath, digest: swapDigest(process.execPath) }, entry, assets })));
  console.log(`script closure ${files.length} files, ${files.reduce((sum, file) => sum + file.bytes, 0)} bytes`);
}
console.log(`built ${outfile} ${Math.round(Bun.file(resolve(outfile)).size / 1048576)} MB in ${Math.round((performance.now() - started) / 1000)} s`);
