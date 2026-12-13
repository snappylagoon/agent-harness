import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";

/** What a rebuilt plugin is: its code evaluated, the file it came from, and every local source file it was built from. */
export type Built = {
  /** Short content hash of the bundle: the same source gives the same hash, so an unchanged rebuild is detectable. */
  readonly hash: string;
  /** The bundle on disk, `<cacheDir>/<id>.<hash>.cjs`. */
  readonly file: string;
  /** Absolute paths of the project's own source files that went into the bundle (not `node_modules`). */
  readonly deps: ReadonlySet<string>;
  /** The CommonJS exports of the evaluated bundle. */
  readonly exports: Record<string, unknown>;
};

export type BundleOptions = {
  readonly id: string;
  readonly entry: string;
  readonly cacheDir: string;
  /** Bare specifiers kept out of the bundle, so every plugin shares one instance (and class identity) of them. */
  readonly external: readonly string[];
  /**
   * Folders of host code that every plugin shares instead of bundling a copy (the application's `src/`): an import that
   * resolves to a file inside one is left as a `require` of that file, so classes, symbols and module state are the host's
   * own and `instanceof` holds across the plugin boundary. Such code is not reloaded by a swap.
   */
  readonly shared?: readonly string[];
};

/** A Bun build plugin that leaves imports of files under `roots` external (as absolute `require`s). */
function sharedPlugin(roots: readonly string[]): Bun.BunPlugin {
  const normal = roots.map((root) => `${resolve(root).replaceAll("\\", "/").replace(/\/+$/, "")}/`);
  return {
    name: "shared-host-code",
    setup(build) {
      build.onResolve({ filter: /^\.|^\/|^[A-Za-z]:[\\/]/ }, (args) => {
        // the path keeps the platform's separators: Bun keys its module registry by them, and a path spelled with the other
        // kind would load a second copy of the module (measured on Windows)
        const target = isAbsolute(args.path) ? resolve(args.path) : resolve(dirname(args.importer), args.path);
        const compared = `${target.replaceAll("\\", "/")}/`;
        return normal.some((root) => compared.startsWith(root)) ? { path: target, external: true } : undefined;
      });
    },
  };
}

const safe = (id: string): string => id.replace(/[^A-Za-z0-9_.-]/g, "_");

/** The file-name prefix of a plugin's bundles, `<id>.`; `sweep` matches on `.cjs` files that are not in use. */
export const bundlePrefix = (id: string): string => `${safe(id)}.`;

export function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Bundle one plugin with `Bun.build` as CommonJS, write it under a content-hashed name and evaluate it.
 *
 * CommonJS and not ESM on purpose: an ESM module that has been imported stays in Bun's module registry for the life of
 * the process (measured, docs/RELOAD.md), whereas a CommonJS bundle evaluated from its text is a function and an exports
 * object that the garbage collector can free once nothing refers to them. Bare imports (the kernel, Cordis) stay as
 * `require("...")` and are resolved from the plugin's own folder, so they are the same instances the host uses.
 */
export async function buildPlugin(options: BundleOptions): Promise<Built> {
  const entry = resolve(options.entry);
  let result: Awaited<ReturnType<typeof Bun.build>>;
  try {
    result = await Bun.build({
      entrypoints: [entry],
      target: "bun",
      format: "cjs",
      external: [...options.external],
      ...(options.shared === undefined || options.shared.length === 0 ? {} : { plugins: [sharedPlugin(options.shared)] }),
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

/** Run a Bun CommonJS bundle (a function expression) without going through the module registry. */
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
