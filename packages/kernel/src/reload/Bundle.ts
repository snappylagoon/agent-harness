import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";

export type Built = {
  readonly hash: string;
  readonly file: string;
  readonly deps: ReadonlySet<string>;
  readonly exports: Record<string, unknown>;
};

export type BundleOptions = {
  readonly id: string;
  readonly entry: string;
  readonly cacheDir: string;
  readonly external: readonly string[];
  readonly shared?: readonly string[];
};

function moduleKey(path: string): string {
  const resolved = resolve(path);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function loadedModules(entry: string): ReadonlySet<string> {
  const cache = (createRequire(entry) as { readonly cache?: Readonly<Record<string, unknown>> }).cache ?? {};
  return new Set(Object.keys(cache).map(moduleKey));
}

function sharedPlugin(roots: readonly string[], loaded: ReadonlySet<string>, entry: string): Bun.BunPlugin {
  const normal = roots.map((root) => `${resolve(root).replaceAll("\\", "/").replace(/\/+$/, "")}/`);
  const entryKey = moduleKey(entry);
  return {
    name: "shared-host-code",
    setup(build) {
      build.onResolve({ filter: /^\.|^\/|^[A-Za-z]:[\\/]/ }, (args) => {
        let target: string;
        try {
          target = resolve(Bun.resolveSync(args.path, dirname(args.importer)));
        } catch {
          target = isAbsolute(args.path) ? resolve(args.path) : resolve(dirname(args.importer), args.path);
        }
        const targetKey = moduleKey(target);
        if (targetKey === entryKey) {
          return undefined;
        }
        const compared = `${target.replaceAll("\\", "/")}/`;
        if (normal.some((root) => compared.startsWith(root))) {
          return { path: target, external: true };
        }
        // Share the host's already-loaded module identity instead of bundling a
        // second copy of configured host bindings. Unloaded source stays bundled,
        // so ordinary plugin dependencies still reload fresh.
        return loaded.has(targetKey) ? { path: target, external: true } : undefined;
      });
    },
  };
}

const safe = (id: string): string => id.replace(/[^A-Za-z0-9_.-]/g, "_");

export const bundlePrefix = (id: string): string => `${safe(id)}.`;

export function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function buildPlugin(options: BundleOptions): Promise<Built> {
  const entry = resolve(options.entry);
  const loaded = loadedModules(entry);
  let result: Awaited<ReturnType<typeof Bun.build>>;
  try {
    result = await Bun.build({
      entrypoints: [entry],
      target: "bun",
      format: "cjs",
      external: [...options.external],
      plugins: [sharedPlugin(options.shared ?? [], loaded, entry)],
      metafile: true,
      throw: false,
    } as Bun.BuildConfig);
  } catch (error) {
    throw new Error(`build failed: ${describe(error)}`);
  }
  const output = result.outputs[0];
  if (!result.success || output === undefined) {
    throw new Error(`build failed: ${result.logs.map((log) => String(log.message ?? log)).join("; ") || "no output"}`);
  }
  const text = await output.text();
  const hash = createHash("sha256").update(text).digest("hex").slice(0, 12);
  mkdirSync(options.cacheDir, { recursive: true });
  const file = join(resolve(options.cacheDir), `${bundlePrefix(options.id)}${hash}.cjs`);
  writeFileSync(file, text);

  const meta = (result as unknown as { metafile?: { inputs: Record<string, unknown> } }).metafile;
  const deps = new Set<string>([entry]);
  for (const path of Object.keys(meta?.inputs ?? {})) {
    const absolute = resolve(process.cwd(), path);
    if (!absolute.split(sep).includes("node_modules")) {
      deps.add(absolute);
    }
  }
  return { hash, file, deps, exports: evaluate(text, file, entry) };
}

function evaluate(text: string, file: string, entry: string): Record<string, unknown> {
  const module = { exports: {} as Record<string, unknown> };
  try {
    const wrapper = (0, eval)(`${text}\n//# sourceURL=${file}`) as (...args: unknown[]) => void;
    if (typeof wrapper !== "function") {
      throw new Error("the bundle is not a CommonJS wrapper");
    }
    wrapper(module.exports, createRequire(entry), module, file, dirname(file));
  } catch (error) {
    throw new Error(`load failed: ${describe(error)}`);
  }
  return module.exports;
}
