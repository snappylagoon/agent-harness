// Build a program that hosts the harness into one executable (`bun build --compile`), with what the bare CLI cannot do: embed libSQL's
// native addon, and ship every registered worker (packages/core/src/Workers.ts) beside the entry. How to use it and what the program must do: docs/COMPILED_BUILD.md.
//
//   bun scripts/BuildSidecar.ts <entry.ts> <out> [--minify] [--sourcemap] [--registered-workers] [--worker <file.ts>]... [--target bun-windows-x64] [--build-id <sha[-dirty]>]
//
// `--registered-workers` ships every worker of the registry (the extractor and the grep worker) and is what every program build passes.
// `--worker <file>` adds one more. Every worker is named flat (`Worker.ts`, `GrepWorker.ts`; `.js` in a --script bundle), so it lands
// beside the main entry, where `workerUrl(id, import.meta.url)` finds it. docs/BUNDLE_CONTRACT.md.
import { existsSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { WORKERS } from "../packages/core/src/Workers";
import { gitBuildId, givenBuildId } from "../apps/agent-harness-api/src/Version";
import { publishSwapFile, swapDigest } from "./selfedit/SwapFiles";
import { SwapArtifactKind, scriptBundleManifestSchema } from "./selfedit/Artifacts";
import { antigravityBuildRuntime } from "../packages/harnesses/src/acp/AntigravityRuntime";
import { codexBuildRuntime } from "../packages/harnesses/src/codex/Runtime";

const ROOT = resolve(import.meta.dir, "..");
const args = process.argv.slice(2);
const flag = (name: string): boolean => args.includes(name);
const values = (name: string): string[] => args.flatMap((a, i) => (a === name ? [args[i + 1]!] : []));
/** The extra entries: the registry's when asked, and every --worker. */
const workerFiles = [...(flag("--registered-workers") ? WORKERS.map((w) => join(ROOT, w.source)) : []), ...values("--worker")].map((w) => resolve(w));
const positional = args.filter((a, i) => !a.startsWith("--") && !["--worker", "--target", "--build-id"].includes(args[i - 1] ?? ""));
const [entry, outfile] = positional;
if (entry === undefined || outfile === undefined) {
  console.error("usage: bun scripts/BuildSidecar.ts <entry.ts> <out> [--minify] [--sourcemap] [--registered-workers] [--worker <file.ts>]... [--target bun-<os>-<arch>]");
  process.exit(2);
}
const hostOs = process.platform === "win32" ? "windows" : process.platform;
const target = (values("--target")[0] ?? `bun-${hostOs}-${process.arch}`) as NonNullable<Bun.CompileBuildOptions["target"]>;

/** The `@libsql/<triple>` package that holds the addon for a Bun target (`bun-windows-x64` is `win32-x64-msvc`). */
function libsqlTriple(bunTarget: string): string {
  const [, os, arch, variant] = bunTarget.split("-");
  if (os === "windows") return `win32-${arch}-msvc`;
  if (os === "linux") return `linux-${arch}-${variant === "musl" ? "musl" : "gnu"}`;
  return `${os}-${arch}`;
}

/** The addon file of a target: in Bun's store (`node_modules/.bun`) or a plain `node_modules`. */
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
// the build id (git sha, `-dirty` when uncommitted changes exist) is fixed here, at build time, and read by apps/agent-harness-api/src/Version.ts
// `--build-id` lets a caller that builds several bundles (the managed desktop: driver and engine) fix ONE id for all of them; each build would otherwise read git
// again, and a change in between (a commit, an edit, a slow `git status`) gives the bundles different ids.
const givenId = values("--build-id")[0];
const buildId = givenId === undefined ? gitBuildId(ROOT) : givenBuildId(givenId);
console.log(`building ${entry} -> ${outfile} for ${target}${flag("--minify") ? " (minified)" : ""}`);
// a script bundle builds the entry under the output's name, and its workers (companions beside it, named by their file) in a second pass
const bundle = (entrypoints: string[], entryName: string): Promise<Bun.BuildOutput> => Bun.build({
  entrypoints,
  naming: { entry: entryName, asset: "assets/[name]-[hash].[ext]" },
  ...(scripted ? { target: "bun" as const, outdir: dirname(resolve(outfile)) } : { compile: { target, outfile: resolve(outfile) } }),
  minify: flag("--minify"),
  sourcemap: flag("--sourcemap") ? "inline" : "none",
  // Opt-in, dev builds only: AGENT_HARNESS_DEV_AWS_PROFILE bakes an AWS profile name and the builder's home folder into the bundle (docs/MODELS.md, "Profiles").
  // Opt-in, dev builds only: AGENT_HARNESS_DEV_PORT bakes the Vite port of a parallel desktop run into the script bundle as one more page origin (scripts/DesktopParallel.ts).
  define: { __ANTIGRAVITY_RUNTIME__: JSON.stringify(scripted ? antigravityBuildRuntime() : null), __CODEX_RUNTIME__: JSON.stringify(scripted ? codexBuildRuntime() : null), __BUILD_ID__: JSON.stringify(buildId), __DEV_PORT__: JSON.stringify(scripted && /^\d{1,5}$/.test(process.env["AGENT_HARNESS_DEV_PORT"] ?? "") ? process.env["AGENT_HARNESS_DEV_PORT"] : ""), __DEV_AWS__: JSON.stringify(scripted && (process.env["AGENT_HARNESS_DEV_AWS_PROFILE"] ?? "") !== "" ? `${process.env["AGENT_HARNESS_DEV_AWS_PROFILE"]}\n${process.env["USERPROFILE"] ?? ""}` : "") },
  // `candidate_view` loads playwright-core with a dynamic import only when a browser is asked for; it is a development tool and is not embedded
  external: ["playwright-core"],
  plugins: [
    {
      // the `libsql` package loads its addon with a computed require (`require(`@libsql/${target}`)`), which a bundler cannot follow:
      // make it a literal require of the file, which the bundler embeds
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
// compiled: one pass, the workers are extra entries named flat; script: the entry under the output's name, then the workers named by their file
const passes = scripted
  ? [await bundle([resolve(entry)], basename(outfile)), ...(workerFiles.length > 0 ? [await bundle(workerFiles, "[name].[ext]")] : [])]
  : [await bundle([resolve(entry), ...workerFiles], "[name].[ext]")];
for (const pass of passes) {
  if (!pass.success) {
    for (const log of pass.logs) console.error(String(log));
    process.exit(1);
  }
}
// the passes can emit the same companion (libSQL's addon is in each): one manifest row per file
const result = { outputs: [...new Map(passes.flatMap((pass) => pass.outputs).map((output) => [resolve(output.path), output])).values()] };
if (scripted) {
  const root = dirname(resolve(outfile));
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
