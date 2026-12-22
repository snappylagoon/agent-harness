import { LastGoodSet, PluginCapability, Service, UserPromptOrigin, definePlugin, watchFiles } from "@agent-harness/kernel";
import type { Context, IUserPromptEntry, IUserPromptsWorkspaceService, IWorkspaceUserPrompt } from "@agent-harness/kernel";
import { copyFileSync, existsSync, type FSWatcher, mkdirSync, statSync, watch } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

import { UserPromptRefused, parseUserPromptFile, readUserPromptText, userPromptFolders, userPromptPaths } from "./UserMarkdown";
import type { IUserPromptFile } from "./UserMarkdown";

declare module "@deepseek-ai/cordis" {
  interface Context {
    userPromptsFiles: UserPromptsFiles;
  }
  interface Events {
    "user-prompts/refused"(refusal: IUserPromptRefusal): void;
  }
}

export interface IUserPromptRefusal {
  readonly path: string;
  readonly message: string;
}

export interface IUserPromptsDirectoryOptions {
  readonly directory?: string;
  readonly directories?: readonly string[];
  readonly prefix?: string;
  readonly watch?: boolean;
  readonly create?: boolean;
  readonly workspace?: boolean;
  readonly migrateFrom?: string;
}

export const USER_PROMPTS_DIR_ENV = "AGENT_HARNESS_USER_PROMPTS_DIR";
export const WORKSPACE_USER_PROMPTS_FOLDER = ".prompts";

export function migrateLegacyCommandPrompts(legacyDir: string | null | undefined, targetDir: string): void {
  if (legacyDir === undefined || legacyDir === null || !existsSync(legacyDir) || !statSync(legacyDir).isDirectory()) {
    return;
  }
  if (resolve(legacyDir) === resolve(targetDir)) {
    return;
  }
  for (const found of userPromptPaths(legacyDir)) {
    const rel = relative(resolve(legacyDir), found.path);
    const dest = join(targetDir, rel);
    if (!existsSync(dest)) {
      mkdirSync(dirname(dest), { recursive: true });
      copyFileSync(found.path, dest);
    }
  }
}

export class UserPromptsFiles extends Service {
  private readonly rereads = new Set<() => void>();

  constructor(
    ctx: Context,
    readonly directory: string | null,
  ) {
    super(ctx, "userPromptsFiles");
  }

  join(reread: () => void): () => void {
    this.rereads.add(reread);
    return () => void this.rereads.delete(reread);
  }

  refresh(): void {
    for (const reread of this.rereads) {
      reread();
    }
  }
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function readFolder(directory: string, prefix: string, origin: UserPromptOrigin): { prompts: Map<string, { text: string; file: IUserPromptFile }>; refused: IUserPromptRefusal[] } {
  const prompts = new Map<string, { text: string; file: IUserPromptFile }>();
  const refused: IUserPromptRefusal[] = [];
  for (const found of userPromptPaths(directory)) {
    try {
      const text = readUserPromptText(found.path);
      const file = parseUserPromptFile(text, found.path, found.namespace, found.base, origin);
      prompts.set(found.path, { text, file: { ...file, name: `${prefix}${file.name}` } });
    } catch (error) {
      refused.push({ path: found.path, message: error instanceof UserPromptRefused ? error.message : `${found.path}: ${message(error)}` });
    }
  }
  return { prompts, refused };
}

function followAlways(ctx: Context, directories: readonly string[], onChange: () => void, debounceMs = 150): void {
  const watchers: FSWatcher[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  const fire = (): void => {
    clearTimeout(timer);
    timer = setTimeout(onChange, debounceMs);
  };
  for (const directory of directories) {
    try {
      watchers.push(watch(directory, { recursive: true }, fire));
    } catch {
      try {
        watchers.push(watch(directory, fire));
      } catch {}
    }
  }
  ctx.effect(() => () => {
    clearTimeout(timer);
    for (const watcher of watchers.splice(0)) {
      watcher.close();
    }
  });
}

class WorkspaceUserPrompts extends Service implements IUserPromptsWorkspaceService {
  constructor(ctx: Context) {
    super(ctx, "userPromptsWorkspace");
  }

  read(workspace: string): { readonly prompts: readonly IWorkspaceUserPrompt[]; readonly refused: readonly string[] } {
    const { prompts, refused } = readFolder(join(workspace, WORKSPACE_USER_PROMPTS_FOLDER), "", UserPromptOrigin.Workspace);
    return {
      prompts: [...prompts.values()].map(({ file }) => ({ id: `${file.name}@workspace`, entry: { ...file.entry, name: file.name } })),
      refused: refused.map((one) => one.message),
    };
  }
}

export default definePlugin<IUserPromptsDirectoryOptions>({
  name: "user-prompts-directory",
  inject: ["userPrompts"],
  capabilities: [PluginCapability.ContributePrompts],
  apply(ctx, options) {
    const prefix = options.prefix ?? "";
    const directories = [...(options.directory === undefined ? [] : [options.directory]), ...(options.directories ?? [])];
    if (options.create === true) {
      for (const directory of directories) {
        mkdirSync(directory, { recursive: true });
      }
    }
    if (options.migrateFrom !== undefined && directories[0] !== undefined) {
      migrateLegacyCommandPrompts(options.migrateFrom, directories[0]);
    }
    if (options.workspace === true) {
      new WorkspaceUserPrompts(ctx);
    }

    const registered = new Map<string, { entry: IUserPromptEntry; remove: () => void }>();
    const files = new LastGoodSet<string, { text: string; file: IUserPromptFile }, IUserPromptRefusal>({
      same: (held, next) => held.text === next.text,
      announce: (refusal) => {
        console.warn(`user prompt file refused: ${refusal.message}`);
        ctx.emit("user-prompts/refused", refusal);
      },
    });

    const idOf = (name: string, path: string): string => `${name}@${UserPromptOrigin.User}:${path}`;

    const settle = (): void => {
      const wanted = new Map([...files.good].map(([path, one]) => [idOf(one.file.name, path), one.file] as const));
      for (const [id, have] of [...registered]) {
        const want = wanted.get(id);
        if (want?.entry !== have.entry) {
          have.remove();
          registered.delete(id);
        }
      }
      for (const [id, file] of wanted) {
        if (!registered.has(id)) {
          registered.set(id, { entry: file.entry, remove: ctx.userPrompts.register(id, { ...file.entry, name: file.name }, ctx) });
        }
      }
    };

    const read = (): void => {
      const good = new Map<string, { text: string; file: IUserPromptFile }>();
      const refused = new Map<string, IUserPromptRefusal>();
      for (const directory of directories) {
        const found = readFolder(directory, prefix, UserPromptOrigin.User);
        for (const [path, one] of found.prompts) {
          good.set(path, one);
        }
        for (const refusal of found.refused) {
          refused.set(refusal.path, refusal);
        }
      }
      files.read({ good, refused });
      settle();
    };

    const reread = (directory: string) => (): void => {
      try {
        read();
      } catch (error) {
        console.warn(`user prompts directory "${directory}" could not be read: ${message(error)}`);
      }
    };
    const service = ctx.get("userPromptsFiles") ?? new UserPromptsFiles(ctx, directories[0] === undefined ? null : resolve(directories[0]));
    ctx.effect(() => service.join(reread(directories.join(", "))));
    if (options.watch === true) {
      followAlways(ctx, directories, reread(directories.join(", ")));
    } else {
      for (const directory of directories) {
        watchFiles(ctx, [directory, ...userPromptFolders(directory)], reread(directory));
      }
    }
    read();
  },
});
