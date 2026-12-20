import { LastGoodPhase, LastGoodSet, definePlugin, watchFiles, PluginCapability } from "@agent-harness/kernel";
import { uiEntryProblems } from "@agent-harness/protocol/wire";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync } from "node:fs";
import { extname, join, resolve } from "node:path";

import { followAlways, safeMode } from "./Store";

declare module "@deepseek-ai/cordis" {
  interface Events {
    "ui/refused"(refusal: IUiRefusal): void;
  }
}

export interface IUiRefusal {
  readonly path: string;
  readonly message: string;
}

export interface IUiDirectoryOptions {
  readonly directory?: string;
  readonly directories?: readonly string[];
  readonly create?: boolean;
  readonly watch?: boolean;
}

export const UI_DIR_ENV = "AGENT_HARNESS_UI_DIR";

export interface IUiFileEntry {
  readonly id: string;
  readonly manifest: Readonly<Record<string, unknown>>;
}

const MANIFEST_FILE = /\.(?:json|ya?ml)$/i;
const LOCAL_ID = /^[a-z0-9_.-]+$/;

const reason = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export function loadUiFile(path: string): readonly IUiFileEntry[] {
  let parsed: unknown;
  try {
    const text = readFileSync(path, "utf8");
    parsed = extname(path).toLowerCase() === ".json" ? JSON.parse(text) : Bun.YAML.parse(text);
  } catch (error) {
    throw new Error(`${path}: not valid ${extname(path).slice(1).toUpperCase()}: ${reason(error)}`);
  }
  const list = Array.isArray(parsed) ? parsed : [parsed];
  const problems: string[] = [];
  const seen = new Set<string>();
  const entries: IUiFileEntry[] = [];
  for (const [index, item] of list.entries()) {
    const where = `entry ${index + 1}`;
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      problems.push(`${where}: not an object`);
      continue;
    }
    const { id, ...manifest } = item as Record<string, unknown>;
    if (typeof id !== "string" || !LOCAL_ID.test(id)) {
      problems.push(`${where}: "id" is a lower case name (letters, digits, "_", "." and "-")`);
      continue;
    }
    if (seen.has(id)) {
      problems.push(`${where} ("${id}"): the id is used twice in the file`);
      continue;
    }
    seen.add(id);
    const issues = manifest["kind"] === "module" ? ["module entries belong to an installed UI plugin"] : uiEntryProblems(manifest);
    if (issues.length > 0) {
      problems.push(...issues.map((issue) => `${where} ("${id}") ${issue}`));
      continue;
    }
    entries.push({ id, manifest });
  }
  if (problems.length > 0) {
    throw new Error(`${path}: ${problems.join("; ")}`);
  }
  return entries;
}

const manifestFiles = (directory: string): string[] =>
  readdirSync(resolve(directory), { withFileTypes: true })
    .filter((entry) => entry.isFile() && MANIFEST_FILE.test(entry.name))
    .map((entry) => join(resolve(directory), entry.name))
    .sort();

export default definePlugin<IUiDirectoryOptions>({
  name: "ui-directory",
  inject: ["ui"],
  capabilities: [PluginCapability.ContributeUi],
  apply(ctx, options) {
    if (safeMode()) {
      return;
    }
    const given = [...(options.directory === undefined ? [] : [options.directory]), ...(options.directories ?? [])];
    const fromEnv = process.env[UI_DIR_ENV];
    const directories = given.length === 0 && fromEnv !== undefined && fromEnv !== "" ? [fromEnv] : given;
    for (const directory of directories) {
      if (options.create === true) {
        mkdirSync(resolve(directory), { recursive: true });
      }
      if (!existsSync(directory) || !statSync(directory).isDirectory()) {
        throw new Error(`ui directory "${directory}" does not exist`);
      }
    }
    const announce = (refusal: IUiRefusal): void => {
      console.warn(`ui manifest refused: ${refusal.message}`);
      ctx.emit("ui/refused", refusal);
    };
    const files = new LastGoodSet<string, readonly IUiFileEntry[], IUiRefusal>({ announce, same: (held, next) => JSON.stringify(held) === JSON.stringify(next) });
    const registered = new Map<string, { readonly value: readonly IUiFileEntry[]; readonly removers: (() => void)[] }>();

    const readAll = (): { good: Map<string, readonly IUiFileEntry[]>; refused: Map<string, IUiRefusal> } => {
      const good = new Map<string, readonly IUiFileEntry[]>();
      const refused = new Map<string, IUiRefusal>();
      const taken = new Map<string, string>();
      for (const directory of directories) {
        let paths: string[];
        try {
          paths = manifestFiles(directory);
        } catch (error) {
          refused.set(directory, { path: directory, message: `${directory}: ${reason(error)}` });
          continue;
        }
        for (const path of paths) {
          try {
            const entries = loadUiFile(path);
            const clash = entries.find((entry) => taken.has(entry.id));
            if (clash !== undefined) {
              throw new Error(`${path}: the id "${clash.id}" is already used by ${taken.get(clash.id)}`);
            }
            entries.forEach((entry) => taken.set(entry.id, path));
            good.set(path, entries);
          } catch (error) {
            refused.set(path, { path, message: reason(error) });
          }
        }
      }
      return { good, refused };
    };

    const sync = (): void => {
      const read = readAll();
      const state = files.read(read);
      ctx.ui.setRefusals(ctx, [...read.refused.values()]);
      const good: ReadonlyMap<string, readonly IUiFileEntry[]> = state.phase === LastGoodPhase.Loading ? new Map() : state.good;
      const changed = [...registered.keys()].filter((path) => registered.get(path)?.value !== good.get(path));
      for (const path of changed) {
        registered.get(path)?.removers.forEach((remove) => remove());
        registered.delete(path);
      }
      for (const [path, value] of good) {
        if (registered.has(path)) {
          continue;
        }
        const removers: (() => void)[] = [];
        for (const entry of value) {
          try {
            removers.push(ctx.ui.register(entry.id, { manifest: entry.manifest, origin: "user" }, ctx));
          } catch (error) {
            announce({ path, message: `${path}: ${reason(error)}` });
          }
        }
        registered.set(path, { value, removers });
      }
    };

    if (options.watch === true) {
      followAlways(ctx, directories, sync);
    } else {
      watchFiles(ctx, directories, sync);
    }
    sync();
  },
});
