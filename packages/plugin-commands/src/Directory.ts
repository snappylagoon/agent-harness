import { LastGoodSet, Service, definePlugin, watchFiles, CommandOrigin, PluginCapability } from "@agent-harness/kernel";
import type { Context, ICommandEntry, ICommandsWorkspaceService, IWorkspaceCommand } from "@agent-harness/kernel";
import { type FSWatcher, mkdirSync, watch } from "node:fs";
import { join, resolve } from "node:path";

import { CommandRefused, commandFolders, commandPaths, parseCommandFile, readCommandText } from "./Markdown";
import type { ICommandFile } from "./Markdown";

declare module "@deepseek-ai/cordis" {
  interface Context {
    commandsFiles: CommandsFiles;
  }
  interface Events {
    "commands/refused"(refusal: ICommandRefusal): void;
  }
}

export interface ICommandRefusal {
  readonly path: string;
  readonly message: string;
}

export interface ICommandsDirectoryOptions {
  readonly directory?: string;
  readonly directories?: readonly string[];
  readonly prefix?: string;
  readonly watch?: boolean;
  readonly create?: boolean;
  readonly workspace?: boolean;
}

export const COMMANDS_DIR_ENV = "AGENT_HARNESS_COMMANDS_DIR";

export class CommandsFiles extends Service {
  private readonly rereads = new Set<() => void>();

  constructor(
    ctx: Context,
    readonly directory: string | null,
  ) {
    super(ctx, "commandsFiles");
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

export const WORKSPACE_COMMANDS_FOLDER = ".commands";

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function readFolder(directory: string, prefix: string, origin: CommandOrigin): { commands: Map<string, { text: string; file: ICommandFile }>; refused: ICommandRefusal[] } {
  const commands = new Map<string, { text: string; file: ICommandFile }>();
  const refused: ICommandRefusal[] = [];
  for (const found of commandPaths(directory)) {
    try {
      const text = readCommandText(found.path);
      const file = parseCommandFile(text, found.path, found.namespace, found.base, origin);
      commands.set(found.path, { text, file: { name: `${prefix}${file.name}`, entry: file.entry } });
    } catch (error) {
      refused.push({ path: found.path, message: error instanceof CommandRefused ? error.message : `${found.path}: ${message(error)}` });
    }
  }
  return { commands, refused };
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
      } catch {
      }
    }
  }
  ctx.effect(() => () => {
    clearTimeout(timer);
    for (const watcher of watchers.splice(0)) {
      watcher.close();
    }
  });
}

class WorkspaceCommands extends Service implements ICommandsWorkspaceService {
  constructor(ctx: Context) {
    super(ctx, "commandsWorkspace");
  }

  read(workspace: string): { readonly commands: readonly IWorkspaceCommand[]; readonly refused: readonly string[] } {
    const { commands, refused } = readFolder(join(workspace, WORKSPACE_COMMANDS_FOLDER), "", CommandOrigin.Workspace);
    return {
      commands: [...commands.values()].map(({ file }) => ({ id: `${file.name}@workspace`, entry: { ...file.entry, name: file.name } })),
      refused: refused.map((one) => one.message),
    };
  }
}

export default definePlugin<ICommandsDirectoryOptions>({
  name: "commands-directory",
  inject: ["commands"],
  capabilities: [PluginCapability.ContributeCommands],
  apply(ctx, options) {
    const prefix = options.prefix ?? "";
    const directories = [...(options.directory === undefined ? [] : [options.directory]), ...(options.directories ?? [])];
    if (options.create === true) {
      for (const directory of directories) {
        mkdirSync(directory, { recursive: true });
      }
    }
    if (options.workspace === true) {
      new WorkspaceCommands(ctx);
    }

    const registered = new Map<string, { entry: ICommandEntry; remove: () => void }>();
    const files = new LastGoodSet<string, { text: string; file: ICommandFile }, ICommandRefusal>({
      same: (held, next) => held.text === next.text,
      announce: (refusal) => {
        console.warn(`command file refused: ${refusal.message}`);
        ctx.emit("commands/refused", refusal);
      },
    });

    const idOf = (name: string, path: string): string => `${name}@${CommandOrigin.User}:${path}`;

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
          registered.set(id, { entry: file.entry, remove: ctx.commands.register(id, { ...file.entry, name: file.name }, ctx) });
        }
      }
    };

    const read = (): void => {
      const good = new Map<string, { text: string; file: ICommandFile }>();
      const refused = new Map<string, ICommandRefusal>();
      for (const directory of directories) {
        const found = readFolder(directory, prefix, CommandOrigin.User);
        for (const [path, one] of found.commands) {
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
        console.warn(`commands directory "${directory}" could not be read: ${message(error)}`);
      }
    };
    const service = ctx.get("commandsFiles") ?? new CommandsFiles(ctx, directories[0] === undefined ? null : resolve(directories[0]));
    ctx.effect(() => service.join(reread(directories.join(", "))));
    if (options.watch === true) {
      followAlways(ctx, directories, reread(directories.join(", ")));
    } else {
      for (const directory of directories) {
        watchFiles(ctx, [directory, ...commandFolders(directory)], reread(directory));
      }
    }
    read();
  },
});
