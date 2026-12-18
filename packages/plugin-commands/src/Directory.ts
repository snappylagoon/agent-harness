import { LastGoodSet, Service, definePlugin, watchFiles, CommandOrigin, PluginCapability } from "@agent-harness/kernel";
import type { Context, ICommandEntry, ICommandsWorkspaceService, IWorkspaceCommand } from "@agent-harness/kernel";
import { type FSWatcher, mkdirSync, watch } from "node:fs";
import { join, resolve } from "node:path";

import { CommandRefused, commandFolders, commandPaths, parseCommandFile, readCommandText } from "./Markdown";
import type { ICommandFile } from "./Markdown";

declare module "@deepseek-ai/cordis" {
  interface Context {
    /** The folder the user's command files are written to (what `commands.save` needs) and a way to read the folders again at once. */
    commandsFiles: CommandsFiles;
  }
  interface Events {
    /** A command file was refused: the last good version of it (or none) keeps serving. */
    "commands/refused"(refusal: ICommandRefusal): void;
  }
}

/** What `commands/refused` carries: the file and why, named. */
export interface ICommandRefusal {
  readonly path: string;
  readonly message: string;
}

export interface ICommandsDirectoryOptions {
  /** A folder of command markdown files (a subfolder is a namespace). A folder that is not there has no commands, and is not an error. */
  readonly directory?: string;
  /** More of the same. */
  readonly directories?: readonly string[];
  /** Prefix for the names (`team-` makes `/team-review`). */
  readonly prefix?: string;
  /**
   * Follow the folder even when the kernel does not watch (`kernel.watch()`): the desktop app's engine never does, and a person who drops a file
   * into their commands folder expects `/name` without a restart. Default false: the kernel decides.
   */
  readonly watch?: boolean;
  /** Create the folder when it is not there (the desktop's user folder is made on first use). Default false. */
  readonly create?: boolean;
  /**
   * Also read `<working folder>/.commands` of a session, when the session's settings turn it on (`commands.workspace`). The content of a
   * working folder is not trusted: its commands are marked `workspace`. Default false.
   */
  readonly workspace?: boolean;
}

/** The environment variable that names the user's command folder (`agha serve --commands`; the desktop app sets it to `<app data>/commands`). */
export const COMMANDS_DIR_ENV = "AGENT_HARNESS_COMMANDS_DIR";

/**
 * The user's command folder, and a re-read that makes a write show in the `commands` registry at once (without waiting for a watcher). With more than one
 * commands directory row the first row's folder is `directory` and `refresh()` reads every row's folders again.
 */
export class CommandsFiles extends Service {
  private readonly rereads = new Set<() => void>();

  constructor(
    ctx: Context,
    /** The first folder of the first commands directory row, or null when it has none. */
    readonly directory: string | null,
  ) {
    super(ctx, "commandsFiles");
  }

  /** Add a row's re-read; the returned function removes it. */
  join(reread: () => void): () => void {
    this.rereads.add(reread);
    return () => void this.rereads.delete(reread);
  }

  /** Read the folders again now. */
  refresh(): void {
    for (const reread of this.rereads) {
      reread();
    }
  }
}

/** The folder of a working folder that holds its commands. */
export const WORKSPACE_COMMANDS_FOLDER = ".commands";

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Read every file of a folder as `origin`: the commands, and the files refused (named). */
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

/** Call `onChange` (debounced) when anything under one of `directories` changes, for the life of the plugin, whether or not the kernel watches. */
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
        // a folder that is not there (yet) is not followed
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

/**
 * Plugin `commands-directory`: reads command markdown files and registers each in `commands` (docs/COMMANDS.md). Mount it again under
 * another row id for another folder. While the kernel watches (`kernel.watch()`) an edit, addition or removal is followed in place; a file
 * that cannot be read is refused by name (`commands/refused`, and the console) and the last good version of it keeps serving. A file
 * whose name a built-in has is listed beside it and answers only with `override: true`. Unmounting removes its commands.
 */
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

    // the last good command of each file (kept while the file is refused), and what is registered for it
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

    // one pass over every folder: what read, and what was refused (named); a file that is gone is gone, one that is only refused keeps its last good version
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

    // a file that is refused at the first read has no last good version: the plugin mounts with the others
    const reread = (directory: string) => (): void => {
      try {
        read();
      } catch (error) {
        console.warn(`commands directory "${directory}" could not be read: ${message(error)}`);
      }
    };
    const service = ctx.get("commandsFiles") ?? new CommandsFiles(ctx, directories[0] === undefined ? null : resolve(directories[0]));
    ctx.effect(() => service.join(reread(directories.join(", "))));
    // `watch` is the plugin's own choice, made from its options: the kernel's `unwatch()` does not stop a folder that asked to be followed always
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
