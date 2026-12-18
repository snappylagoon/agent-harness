import { LastGoodPhase, LastGoodSet, definePlugin, watchFiles, PluginCapability } from "@agent-harness/kernel";
import { uiEntryProblems } from "@agent-harness/protocol/wire";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync } from "node:fs";
import { extname, join, resolve } from "node:path";

import { followAlways, safeMode } from "./Store";

declare module "@deepseek-ai/cordis" {
  interface Events {
    /** A manifest file was refused (a bad entry, or the folder could not be read): the last good version of that file keeps serving. */
    "ui/refused"(refusal: IUiRefusal): void;
  }
}

/** What `ui/refused` carries: the file and why, named. */
export interface IUiRefusal {
  readonly path: string;
  readonly message: string;
}

export interface IUiDirectoryOptions {
  /** A folder of manifest files (`*.json`, `*.yaml`, `*.yml`). */
  readonly directory?: string;
  /** More of the same. */
  readonly directories?: readonly string[];
  /** Make the folders when they are not there (the desktop's user folder is made on first use). Default false: a missing folder is an error. */
  readonly create?: boolean;
  /**
   * Follow the folders with the plugin's own watcher even when the kernel does not watch (`kernel.watch()`): the desktop engine never does.
   * Default false: the kernel decides.
   */
  readonly watch?: boolean;
}

/** The folder read when neither `directory` nor `directories` is given (the desktop app sets it to `<app data>/ui`). */
export const UI_DIR_ENV = "AGENT_HARNESS_UI_DIR";

/** One entry of a file: its local id and the manifest (the file's object without `id`). */
export interface IUiFileEntry {
  readonly id: string;
  readonly manifest: Readonly<Record<string, unknown>>;
}

const MANIFEST_FILE = /\.(?:json|ya?ml)$/i;
const LOCAL_ID = /^[a-z0-9_.-]+$/;

const reason = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * Read one manifest file: an object, or a list of objects, each with an `id` and the fields of a manifest entry
 * (docs/specs/UI_SLOTS.md). A file is good as a whole or refused as a whole, with every problem named.
 */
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

/**
 * Plugin `ui-directory`: reads the manifest files of a folder (`config/ui/`, or `AGENT_HARNESS_UI_DIR` when no folder is given) and registers their entries in `ui`, owned by this plugin's row
 * id. While the kernel watches, an edit is applied in place: a file that still reads replaces its entries at once; one that no longer reads
 * is refused (named in `ui/refused`, and its last good entries keep serving). An id used by two files belongs to the first file by name; the
 * second is refused.
 */
export default definePlugin<IUiDirectoryOptions>({
  name: "ui-directory",
  inject: ["ui"],
  capabilities: [PluginCapability.ContributeUi],
  apply(ctx, options) {
    if (safeMode()) {
      // safe mode (AGENT_HARNESS_SAFE_MODE=1): nothing a person or the agent wrote is served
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

    // one pass: the files that read, and the ones refused (a repeated id across files is a refusal of the later file)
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
