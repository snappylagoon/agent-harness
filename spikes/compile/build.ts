// Compile a program with the recipe that works (spikes/compile/README.md):
//   bun build.ts <entry.ts> <out.exe> [--minify] [--sourcemap] [--worker <file.ts>]... [--target bun-windows-x64]
// The build plugin rewrites the one computed require of the `libsql` package (`require(`@libsql/${target}`)`) into a literal require of
// the platform's .node file, so the bundler embeds the addon in the executable.
import { existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";

const args = process.argv.slice(2);
const flag = (name: string): boolean => args.includes(name);
const values = (name: string): string[] => args.flatMap((a, i) => (a === name ? [args[i + 1]!] : []));
const [entry, outfile] = args.filter((a, i) => !a.startsWith("--") && !values("--worker").includes(a) && args[i - 1] !== "--target");
if (!entry || !outfile) throw new Error("usage: bun build.ts <entry.ts> <out.exe> [--minify] [--sourcemap] [--worker f.ts]");
const target = (values("--target")[0] ?? "bun-windows-x64") as "bun-windows-x64";
const triple = target.replace("bun-", "").replace("windows", "win32") + (target.includes("windows") ? "-msvc" : "");

const store = resolve(import.meta.dir, "../../node_modules/.bun");
const addonDir = readdirSync(store).find((d) => d.startsWith(`@libsql+${triple}@`));
if (!addonDir) throw new Error(`no @libsql/${triple} in ${store}`);
const addon = join(store, addonDir, "node_modules/@libsql", triple, "index.node").replaceAll("\\", "/");
if (!existsSync(addon)) throw new Error(`missing ${addon}`);

const result = await Bun.build({
  entrypoints: [resolve(entry), ...values("--worker").map((w) => resolve(w))],
  ...(flag("--no-compile") ? { target: "bun" as const, outdir: resolve(outfile) } : { compile: { target, outfile: resolve(outfile) } }),
  minify: flag("--minify"),
  sourcemap: flag("--sourcemap") ? "inline" : "none",
  plugins: flag("--no-plugin") ? [] : [
    {
      name: "libsql-literal-require",
      setup(build) {
        build.onLoad({ filter: /libsql.index[.]js$/ }, async ({ path }) => {
          const source = await Bun.file(path).text();
          const needle = "return require(`@libsql/${target}`);";
          if (!source.includes(needle)) return undefined;
          const patched = source.replace(needle, `return require(${JSON.stringify(addon)});`);
          return { contents: patched, loader: "js" };
        });
      },
    },
  ],
});
if (!result.success) {
  for (const log of result.logs) console.error(String(log));
  process.exit(1);
}
console.log("built", outfile, `${Math.round(Bun.file(outfile).size / 1048576)} MB`);
