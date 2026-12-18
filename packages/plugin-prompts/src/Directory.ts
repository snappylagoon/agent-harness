import { LastGoodSet, Service, definePlugin, watchFiles, PluginCapability } from "@agent-harness/kernel";
import type { Context, IPromptEntry } from "@agent-harness/kernel";
import { type FSWatcher, existsSync, readdirSync, readFileSync, statSync, watch } from "node:fs";
import { basename, join, resolve } from "node:path";

import { isPromptOperation, PROMPT_OPERATIONS } from "./Defaults";
import { promptSnapshot, takeOwnWrite } from "./Edit";
import { checkPrompt, parsePromptFile, PromptRefused } from "./Format";
import type { IPromptRefusal, IPromptSpec } from "./Format";

declare module "@deepseek-ai/cordis" {
  interface Context {
    /** The folder the prompt files are written to (what `prompts.set` needs) and a way to read it again at once. */
    promptsFiles: PromptsFiles;
  }
  interface Events {
    /** A prompt file or inline prompt was refused: the previous prompt for the operation stays. */
    "prompts/refused"(refusal: IPromptRefusal): void;
  }
}

export interface IPromptsDirectoryOptions {
  /** The folder of `<prompt id>.md` files (`op_title_generate.md`, `op_summaries_session.md` ...; (top level only; `README.md` and subfolders such as `examples/` are not read). */
  readonly directory?: string;
  /**
   * Prompts given inline, by prompt id (`op_decide`): text (a plain prompt with no parameters) or `{description, parameters, template}`.
   * They sit under the folder: a file for the same operation wins over its inline prompt.
   */
  readonly prompts?: Readonly<Record<string, string | IPromptSpec>>;
  /**
   * Follow the folder even when the kernel does not watch (`kernel.watch()`): the desktop app's engine never does, and a person who saves a prompt in the
   * app expects the next operation call to use it. Default false: the kernel decides.
   */
  readonly watch?: boolean;
}

/** The environment variable that names the user's prompts folder (the desktop app sets it to `<app data>/prompts`). */
export const PROMPTS_DIR_ENV = "AGENT_HARNESS_PROMPTS_DIR";

/** The folder the plugin reads, and a re-read that makes a write show in the `prompts` registry at once (without waiting for a watcher). */
export class PromptsFiles extends Service {
  constructor(
    ctx: Context,
    /** The folder of `op_*.md` files, or null when the plugin has none. */
    readonly directory: string | null,
    private readonly reread: () => void,
  ) {
    super(ctx, "promptsFiles");
  }

  /** Read the folder again now. */
  refresh(): void {
    this.reread();
  }
}

/** Call `onChange` (debounced) when anything in `directory` changes, for the life of the plugin, whether or not the kernel watches. */
function followAlways(ctx: Context, directory: string, onChange: () => void, debounceMs = 150): void {
  const watchers: FSWatcher[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    watchers.push(
      watch(directory, () => {
        clearTimeout(timer);
        timer = setTimeout(onChange, debounceMs);
      }),
    );
  } catch {
    // a folder that cannot be watched is not followed
  }
  ctx.effect(() => () => {
    clearTimeout(timer);
    for (const watcher of watchers.splice(0)) {
      watcher.close();
    }
  });
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The prompt ids files are named by start with this. */
const ID_PREFIX = "op_";

/** What a file name that is not a prompt id is told: the id it probably meant. */
function unprefixed(name: string): string {
  const meant = isPromptOperation(`${ID_PREFIX}${name}`) ? `did you mean ${ID_PREFIX}${name}.md?` : `operation prompt ids are [${PROMPT_OPERATIONS.join(", ")}]`;
  return `${name}.md is not an operation prompt id: ${meant}`;
}

function promptFiles(directory: string): { operation: string; path: string }[] {
  return readdirSync(resolve(directory), { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".md") && entry.name !== "README.md")
    .map((entry) => ({ operation: basename(entry.name, ".md"), path: join(resolve(directory), entry.name) }))
    .sort((a, b) => a.operation.localeCompare(b.operation));
}

/**
 * Plugin `prompts-directory`: puts the prompts of `config/prompts/<operation>.md` (and the `prompts` option) in the `prompts`
 * registry, keyed by operation. The operations read the registry at each call, so while the kernel watches
 * (`kernel.watch()`) an edit, addition or removal is followed by the next call (with `watch: true` the folder is followed whether or not the kernel watches). A file that is refused (it does not parse,
 * names an unknown operation, declares other parameters than the operation fills) leaves the previous prompt in place and is
 * announced as `prompts/refused` (and written to the console); a removed file falls back to the inline prompt, then to the
 * built-in default. Unmounting removes every prompt it registered.
 */
export default definePlugin<IPromptsDirectoryOptions>({
  name: "prompts-directory",
  inject: ["prompts"],
  capabilities: [PluginCapability.ContributePrompts],
  apply(ctx, options) {
    const directory = options.directory;
    if (directory !== undefined && (!existsSync(directory) || !statSync(directory).isDirectory())) {
      throw new Error(`prompts directory "${directory}" does not exist`);
    }
    const refusalOf = (operation: string, source: string, why: string): IPromptRefusal => ({ operation, source, message: `prompt "${operation}" (${source}) refused: ${why}` });
    const announce = (refusal: IPromptRefusal): void => {
      console.warn(refusal.message);
      ctx.emit("prompts/refused", refusal);
    };
    const reasonOf = (error: unknown): string => (error instanceof PromptRefused ? error.message : message(error));

    const inline = new Map<string, IPromptEntry>();
    for (const [operation, given] of Object.entries(options.prompts ?? {})) {
      try {
        inline.set(operation, checkPrompt(operation, typeof given === "string" ? { template: given } : given));
      } catch (error) {
        announce(refusalOf(operation, "inline", reasonOf(error)));
      }
    }

    // what the folder holds now; a file's prompt is the last good one, kept while the file is refused
    const files = new LastGoodSet<string, { text: string; entry: IPromptEntry }, IPromptRefusal>({ same: (held, next) => held.text === next.text, announce });
    const registered = new Map<string, { entry: IPromptEntry; remove: () => void }>();

    const settle = (operation: string): void => {
      const wanted = files.good.get(operation)?.entry ?? inline.get(operation);
      const have = registered.get(operation);
      if (have?.entry === wanted) {
        return;
      }
      have?.remove();
      registered.delete(operation);
      if (wanted !== undefined) {
        registered.set(operation, { entry: wanted, remove: ctx.prompts.register(operation, wanted, ctx) });
      }
    };

    // the history hook: a file of this pass that read (never a refused one) and whose snapshot differs from what this process last handed is given to the
    // `versions` seam as source `file`; the seam writes nothing when the content equals the latest version. What the host or the tool wrote itself is
    // recorded by them with their caller, so it is skipped here. A removed file is not recorded (only a reset records a tombstone).
    const handed = new Map<string, string>();
    const recordReloads = (good: ReadonlyMap<string, { text: string }>): void => {
      const versions = ctx.get("versions");
      if (versions === undefined) {
        return;
      }
      for (const known of [...handed.keys()].filter((id) => !good.has(id))) {
        handed.delete(known);
      }
      for (const [id, held] of good) {
        const snapshot = promptSnapshot(id, held.text);
        const stamp = JSON.stringify(snapshot);
        const own = directory !== undefined && takeOwnWrite(join(resolve(directory), `${id}.md`), held.text);
        if (handed.get(id) === stamp) {
          continue;
        }
        handed.set(id, stamp);
        if (own) {
          continue;
        }
        versions.record("prompt", id, snapshot, { author: null, source: "file" }).catch((error: unknown) => console.warn(`prompt history could not record ${id}: ${message(error)}`));
      }
    };

    // one pass over the folder: the prompts that read, and the files refused (named)
    const read = (): void => {
      const good = new Map<string, { text: string; entry: IPromptEntry }>();
      const refused = new Map<string, IPromptRefusal>();
      for (const file of directory === undefined ? [] : promptFiles(directory)) {
        if (!file.operation.startsWith(ID_PREFIX)) {
          refused.set(file.operation, refusalOf(file.operation, file.path, unprefixed(file.operation)));
          continue;
        }
        try {
          const text = readFileSync(file.path, "utf8");
          good.set(file.operation, { text, entry: checkPrompt(file.operation, parsePromptFile(text)) });
        } catch (error) {
          refused.set(file.operation, refusalOf(file.operation, file.path, reasonOf(error)));
        }
      }
      const before = [...files.good.keys()];
      files.read({ good, refused });
      recordReloads(good);
      for (const operation of new Set([...before, ...files.good.keys(), ...inline.keys()])) {
        settle(operation);
      }
    };

    const reread = (): void => {
      try {
        read();
      } catch (error) {
        console.warn(`prompts directory "${directory ?? ""}" could not be read: ${message(error)}`);
      }
    };
    // eslint-disable-next-line no-new
    new PromptsFiles(ctx, directory === undefined ? null : resolve(directory), reread);
    if (directory !== undefined) {
      if (options.watch === true) {
        followAlways(ctx, directory, reread);
      } else {
        watchFiles(ctx, [directory], reread);
      }
    }
    read();
  },
});
