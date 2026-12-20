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
    promptsFiles: PromptsFiles;
  }
  interface Events {
    "prompts/refused"(refusal: IPromptRefusal): void;
  }
}

export interface IPromptsDirectoryOptions {
  readonly directory?: string;
  readonly prompts?: Readonly<Record<string, string | IPromptSpec>>;
  readonly watch?: boolean;
}

export const PROMPTS_DIR_ENV = "AGENT_HARNESS_PROMPTS_DIR";

export class PromptsFiles extends Service {
  constructor(
    ctx: Context,
    readonly directory: string | null,
    private readonly reread: () => void,
  ) {
    super(ctx, "promptsFiles");
  }

  refresh(): void {
    this.reread();
  }
}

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

const ID_PREFIX = "op_";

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
