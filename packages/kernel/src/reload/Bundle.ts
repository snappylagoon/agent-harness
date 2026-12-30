import * as hostCore from "@snappylagoon/core";
import * as hostCoreCordis from "@snappylagoon/core/cordis";
import * as hostLifecycle from "@snappylagoon/core/lifecycle";
import * as hostCordis from "@deepseek-ai/cordis";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";

import { configuredSharedModules } from "./SharedModules";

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
  /** Explicit host singleton module files; only these relative imports share loaded identity. */
  readonly sharedModules?: readonly string[];
};

function fileKey(path: string): string {
  const resolved = resolve(path);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function sharedPlugin(roots: readonly string[], modules: ReadonlySet<string>, entry: string): Bun.BunPlugin {
  const normal = roots.map((root) => `${resolve(root).replaceAll("\\", "/").replace(/\/+$/, "")}/`);
  const entryKey = fileKey(entry);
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
        const targetKey = fileKey(target);
        if (targetKey === entryKey) {
          return undefined;
        }
        const compared = `${target.replaceAll("\\", "/")}/`;
        if (normal.some((root) => compared.startsWith(root))) {
          return { path: target, external: true };
        }
        // Only explicitly configured host singleton modules are shared. Ordinary
        // relative plugin dependencies stay bundled and reload fresh.
        return modules.has(targetKey) ? { path: target, external: true } : undefined;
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
  const modules = new Set((options.sharedModules ?? configuredSharedModules()).map(fileKey));
  let result: Awaited<ReturnType<typeof Bun.build>>;
  try {
    result = await Bun.build({
      entrypoints: [entry],
      target: "bun",
      format: "cjs",
      external: [...options.external],
      plugins: [sharedPlugin(options.shared ?? [], modules, entry)],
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

// Capture the host's public peers, including in a compiled host where no
// physical node_modules tree is available. Never select a plugin's peer copy.
const hostPeers: Readonly<Record<string, unknown>> = {
  "@snappylagoon/core": hostCore,
  "@snappylagoon/core/cordis": hostCoreCordis,
  "@snappylagoon/core/lifecycle": hostLifecycle,
  "@deepseek-ai/cordis": hostCordis,
};

function hostDependency(id: string): boolean {
  return id === "@snappylagoon/core" || id.startsWith("@snappylagoon/core/") ||
    id === "@deepseek-ai/cordis" || id.startsWith("@deepseek-ai/cordis/") ||
    id.startsWith("@agent-harness/") || id === "@harness/kernel" || id === "zod" || id.startsWith("zod/");
}

function requireForPlugin(entry: string): NodeJS.Require {
  const pluginRequire = createRequire(entry);
  const hostRequire = createRequire(import.meta.url);
  const bound = Object.assign((id: string): unknown => {
    if (Object.hasOwn(hostPeers, id)) return hostPeers[id];
    return (hostDependency(id) ? hostRequire : pluginRequire)(id);
  }, pluginRequire);
  bound.resolve = Object.assign((id: string, options?: { paths?: string[] }): string => {
    // Do not allow caller-supplied lookup paths to redirect host-owned peers.
    return hostDependency(id) ? hostRequire.resolve(id) : pluginRequire.resolve(id, options);
  }, pluginRequire.resolve);
  bound.resolve.paths = (id: string) => (hostDependency(id) ? hostRequire : pluginRequire).resolve.paths(id);
  return bound;
}

function evaluate(text: string, file: string, entry: string): Record<string, unknown> {
  const module = { exports: {} as Record<string, unknown> };
  try {
    const wrapper = (0, eval)(`${text}\n//# sourceURL=${file}`) as (...args: unknown[]) => void;
    if (typeof wrapper !== "function") {
      throw new Error("the bundle is not a CommonJS wrapper");
    }
    wrapper(module.exports, requireForPlugin(entry), module, file, dirname(file));
  } catch (error) {
    throw new Error(`load failed: ${describe(error)}`);
  }
  return module.exports;
}
