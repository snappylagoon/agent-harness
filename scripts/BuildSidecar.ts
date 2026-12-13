// Build a program that hosts the harness into one executable (`bun build --compile`), with what the bare CLI cannot do: embed libSQL's
// native addon, and ship the extractor Worker as a second entry. How to use it and what the program must do: docs/COMPILED_BUILD.md.
//
//   bun scripts/BuildSidecar.ts <entry.ts> <out> [--minify] [--sourcemap] [--worker <file.ts>]... [--target bun-windows-x64]
//
// `--worker packages/plugin-extractors/src/Worker.ts` ships the extractor worker. Every entry is named flat (`[name].[ext]`), so a
// worker file lands beside the main entry and the program finds it with `new URL("./Worker.ts", import.meta.url)`.
import { existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { gitBuildId } from "../apps/agent-harness-api/src/Version";

const ROOT = resolve(import.meta.dir, "..");
const args = process.argv.slice(2);
const flag = (name: string): boolean => args.includes(name);
const values = (name: string): string[] => args.flatMap((a, i) => (a === name ? [args[i + 1]!] : []));
const positional = args.filter((a, i) => !a.startsWith("--") && !["--worker", "--target"].includes(args[i - 1] ?? ""));
const [entry, outfile] = positional;
if (entry === undefined || outfile === undefined) {
  console.error("usage: bun scripts/BuildSidecar.ts <entry.ts> <out> [--minify] [--sourcemap] [--worker <file.ts>]... [--target bun-<os>-<arch>]");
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
const started = performance.now();
// the build id (git sha, `-dirty` when uncommitted changes exist) is fixed here, at build time, and read by apps/agent-harness-api/src/Version.ts
const buildId = gitBuildId(ROOT);
console.log(`building ${entry} -> ${outfile} for ${target}${flag("--minify") ? " (minified)" : ""}`);
const result = await Bun.build({
  entrypoints: [resolve(entry), ...values("--worker").map((w) => resolve(w))],
  naming: { entry: "[name].[ext]" },
  compile: { target, outfile: resolve(outfile) },
  minify: flag("--minify"),
  sourcemap: flag("--sourcemap") ? "inline" : "none",
  define: { __BUILD_ID__: JSON.stringify(buildId) },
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
if (!result.success) {
  for (const log of result.logs) console.error(String(log));
  process.exit(1);
}
console.log(`built ${outfile} ${Math.round(Bun.file(resolve(outfile)).size / 1048576)} MB in ${Math.round((performance.now() - started) / 1000)} s`);
