import { AgentScope, parseAgentYaml } from "@agent-harness/core";
import type { AgentDefinition } from "@agent-harness/core";
import { LastGoodSet, definePlugin, watchFiles, PluginCapability } from "@agent-harness/kernel";
import type { Context, IAgentEntry } from "@agent-harness/kernel";
import { Service } from "@deepseek-ai/cordis";
import { type FSWatcher, mkdirSync, readFileSync, readdirSync, statSync, watch } from "node:fs";
import { join, resolve } from "node:path";

import builder from "../../../config/agents/builder.agent.yaml" with { type: "text" };
import codeReviewer from "../../../config/agents/code-reviewer.agent.yaml" with { type: "text" };
import computerOperator from "../../../config/agents/computer-operator.agent.yaml" with { type: "text" };
import explorer from "../../../config/agents/explorer.agent.yaml" with { type: "text" };
import orchestrator from "../../../config/agents/orchestrator.agent.yaml" with { type: "text" };
import researcher from "../../../config/agents/researcher.agent.yaml" with { type: "text" };
import reviewer from "../../../config/agents/reviewer.agent.yaml" with { type: "text" };
import webResearcher from "../../../config/agents/web-researcher.agent.yaml" with { type: "text" };
import { AGENT_FILE_SUFFIX, PROJECT_AGENTS_FOLDER, agentEntryOf, agentIdOf, agentKeyOf, agentSnapshot, canEditScope, instructionsFileTextOf, shadowAgents } from "./Resolve";
import type { IAgentRead, IAgentWarning } from "./Resolve";
import { takeOwnWrite } from "./Write";

declare module "@deepseek-ai/cordis" {
  interface Context {
    /** Where the agent files are written (what `agents.save` needs) and a way to read them again at once. */
    agentsFiles: AgentsFiles;
  }
  interface Events {
    /** An agent file was refused: the last good version of it (or none) keeps serving. */
    "agents/refused"(refusal: IAgentRefusal): void;
    /** An agent loaded with something to know: a file name that is not its slug, or a name shadowed by a higher scope. */
    "agents/warned"(warning: IAgentRefusal): void;
  }
}

/** What `agents/refused` and `agents/warned` carry: the file and why, named. */
export interface IAgentRefusal {
  readonly path: string;
  readonly message: string;
}

/** The environment variable that names the user's agents folder (the desktop app sets it to `<app data>/agents`). */
export const AGENTS_DIR_ENV = "AGENT_HARNESS_AGENTS_DIR";

/** The folders the plugin reads that a person may write to, and a re-read that makes a write show in the catalogue at once (without waiting for a watcher). */
export class AgentsFiles extends Service {
  constructor(
    ctx: Context,
    /** The user's folder, or null when the host has none. */
    readonly user: string | null,
    /** The `.agent-harness/agents` folder of each project, in the order given. */
    readonly projects: readonly string[],
    private readonly reread: () => void,
  ) {
    super(ctx, "agentsFiles");
  }

  /** Read the folders again now. */
  refresh(): void {
    this.reread();
  }
}

export interface IAgentsDirectoryOptions {
  /** The user's folder of `*.agent.yaml` files (default: `AGENT_HARNESS_AGENTS_DIR`). Editable in the app. A folder that is not there has no agents, and is not an error. */
  readonly user?: string;
  /** Project folders: each one's `.agent-harness/agents` is read. A project's agent shadows the user's. */
  readonly projects?: readonly string[];
  /** The example agents the app ships (`config/agents/`, carried inside the program). Read-only. Default false. */
  readonly shipped?: boolean;
  /** Agents of installed bundles: the bundle's name to the folder of its `*.agent.yaml` files. Their ids are `<bundle>:<slug>`; read-only. */
  readonly bundles?: Readonly<Record<string, string>>;
  /** Follow the folders even when the kernel does not watch (the desktop app's engine never does). Default false: the kernel decides. */
  readonly watch?: boolean;
  /** Create the user's folder when it is not there. Default false. */
  readonly create?: boolean;
}

/** The example agents, as text (so a compiled program carries them). */
const SHIPPED: Readonly<Record<string, string>> = { builder, "code-reviewer": codeReviewer, "computer-operator": computerOperator, explorer, orchestrator, researcher, reviewer, "web-researcher": webResearcher };

type Source = { readonly directory: string; readonly scope: AgentScope; readonly bundle?: string };

/** What one file gave: its text (to tell a change), and the read it made, with what to say about it. */
type Held = { readonly text: string; readonly read: IAgentRead; readonly warnings: readonly IAgentWarning[] };

const reason = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const isFolder = (path: string): boolean => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

/** The paths of the `.agent.yaml` files of a folder; a folder that is not there has none. */
function filesOf(directory: string): string[] {
  if (!isFolder(directory)) {
    return [];
  }
  return readdirSync(directory)
    .filter((name) => name.endsWith(AGENT_FILE_SUFFIX))
    .sort()
    .map((name) => resolve(join(directory, name)));
}

const isRefusal = (value: Held | IAgentRefusal): value is IAgentRefusal => "message" in value;

/** Parse one file of a scope: the held read, or the refusal naming the file and every key that is wrong. */
function parseFile(path: string, text: string, source: Pick<Source, "scope" | "bundle">): Held | IAgentRefusal {
  const parsed = parseAgentYaml(text, source.scope);
  if (!parsed.ok) {
    return { path, message: `${path}: ${parsed.errors.map((error) => (error.path === "" ? error.message : `${error.path}: ${error.message}`)).join("; ")}` };
  }
  const slug = parsed.definition.agent;
  const name = path.split(/[\\/]/).at(-1) ?? path;
  const warnings = name === `${slug}${AGENT_FILE_SUFFIX}` ? [] : [{ path, message: `${path}: the file declares "${slug}"; name it ${slug}${AGENT_FILE_SUFFIX}` }];
  const id = agentIdOf(slug, source.scope, source.bundle);
  const file = parsed.definition.instructionsFile;
  const instructionsText = file === undefined ? undefined : instructionsFileTextOf(parsed.definition, path);
  return { text, warnings, read: { id, scope: source.scope, path, entry: agentEntryOf(parsed, source.scope, path, source.bundle, instructionsText) } };
}

/** Call `onChange` (debounced) when anything in one of `directories` changes, for the life of the plugin, whether or not the kernel watches. */
function followAlways(ctx: Context, directories: readonly string[], onChange: () => void, debounceMs = 150): void {
  const watchers: FSWatcher[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  const fire = (): void => {
    clearTimeout(timer);
    timer = setTimeout(onChange, debounceMs);
  };
  for (const directory of directories) {
    try {
      watchers.push(watch(directory, fire));
    } catch {
      // a folder that is not there (yet) is not followed
    }
  }
  ctx.effect(() => () => {
    clearTimeout(timer);
    for (const watcher of watchers.splice(0)) {
      watcher.close();
    }
  });
}

/**
 * Plugin `agents-directory`: reads the `*.agent.yaml` files of the shipped examples, the user's folder, projects and bundles and registers each as an agent
 * in `agents` (docs/AGENTS.md). Project over user over shipped: a shadowed name is named in `agents/warned`. A bundle's agent is `<bundle>:<slug>` and never
 * shadows. A file that does not read is refused by name (`agents/refused`, and the console) and the last good version of it keeps serving. While the kernel
 * watches (or with `watch: true`) an edit, addition or removal is followed in place. Unmounting removes its agents.
 */
export default definePlugin<IAgentsDirectoryOptions>({
  name: "agents-directory",
  inject: ["agents"],
  capabilities: [PluginCapability.ContributeAgents],
  apply(ctx, options) {
    const user = options.user ?? process.env[AGENTS_DIR_ENV];
    if (options.create === true && user !== undefined) {
      mkdirSync(user, { recursive: true });
    }
    const sources: Source[] = [
      ...(options.projects ?? []).map((project): Source => ({ directory: join(project, PROJECT_AGENTS_FOLDER), scope: AgentScope.Project })),
      ...(user === undefined ? [] : [{ directory: user, scope: AgentScope.User } satisfies Source]),
      ...Object.entries(options.bundles ?? {}).map(([bundle, directory]): Source => ({ directory, scope: AgentScope.Bundle, bundle })),
    ];
    const directories = sources.map((source) => source.directory);

    const files = new LastGoodSet<string, Held, IAgentRefusal>({
      same: (held, next) => held.text === next.text,
      announce: (refusal) => {
        console.warn(`agent file refused: ${refusal.message}`);
        ctx.emit("agents/refused", refusal);
      },
    });
    const registered = new Map<string, { entry: IAgentEntry; remove: () => void }>();
    let told = new Set<string>();

    // what the registry should hold now: every good file with the names settled, and the warnings not yet told
    const settle = (): void => {
      const reads = [...files.good.values()];
      const { kept, shadowed } = shadowAgents(reads.map((held) => held.read));
      const wanted = new Map(kept.map((one) => [one.id, one.entry] as const));
      for (const [id, have] of [...registered]) {
        if (wanted.get(id) !== have.entry) {
          have.remove();
          registered.delete(id);
        }
      }
      for (const [id, entry] of wanted) {
        if (!registered.has(id)) {
          registered.set(id, { entry, remove: ctx.agents.register(id, entry, ctx) });
        }
      }
      const warnings = [...reads.flatMap((held) => held.warnings), ...shadowed];
      for (const warning of warnings) {
        if (!told.has(warning.message)) {
          console.warn(`agent warning: ${warning.message}`);
          ctx.emit("agents/warned", warning);
        }
      }
      told = new Set(warnings.map((warning) => warning.message));
    };

    // the history hook: a user or project file of this pass that read (never a refused one, which keeps its last good version) and whose snapshot
    // (the definition and the text of its instructions file) changed is handed to the `versions` seam as source `file`; the seam writes nothing when
    // the content equals the latest version. What this process wrote itself (save, restore, import) is recorded by the host with its caller, so it
    // is skipped here.
    const handed = new Map<string, string>();
    const recordReloads = (good: ReadonlyMap<string, Held>): void => {
      const versions = ctx.get("versions");
      if (versions === undefined) {
        return;
      }
      for (const path of [...handed.keys()].filter((known) => !good.has(known))) {
        handed.delete(path);
      }
      for (const [path, held] of good) {
        if (!canEditScope(held.read.scope)) {
          continue;
        }
        const definition = held.read.entry.definition as AgentDefinition;
        const snapshot = agentSnapshot(definition, held.read.scope, path);
        const stamp = JSON.stringify(snapshot);
        const own = takeOwnWrite(path, held.text);
        if (handed.get(path) === stamp) {
          continue;
        }
        handed.set(path, stamp);
        if (own) {
          continue;
        }
        versions
          .record("agent", agentKeyOf(held.read.scope, definition.agent), snapshot, { author: null, source: "file" })
          .catch((error: unknown) => console.warn(`agent history could not record ${path}: ${reason(error)}`));
      }
    };

    // one pass over every source: the files that read, and the ones refused (named); a file that is gone is gone, one that is only refused keeps its last good version
    const read = (): void => {
      const good = new Map<string, Held>();
      const refused = new Map<string, IAgentRefusal>();
      const take = (path: string, text: string, source: Pick<Source, "scope" | "bundle">): void => {
        const result = parseFile(path, text, source);
        if (isRefusal(result)) {
          refused.set(path, result);
        } else {
          good.set(path, result);
        }
      };
      if (options.shipped === true) {
        for (const [slug, text] of Object.entries(SHIPPED)) {
          take(`config/agents/${slug}${AGENT_FILE_SUFFIX}`, text, { scope: AgentScope.Shipped });
        }
      }
      for (const source of sources) {
        for (const path of filesOf(source.directory)) {
          try {
            take(path, readFileSync(path, "utf8"), source);
          } catch (error) {
            refused.set(path, { path, message: `${path}: ${reason(error)}` });
          }
        }
      }
      files.read({ good, refused });
      settle();
      recordReloads(good);
    };

    // a pass that fails (a folder that cannot be listed) is told, and the last good set keeps serving
    const reread = (): void => {
      try {
        read();
      } catch (error) {
        console.warn(`agents directory could not be read: ${reason(error)}`);
      }
    };
    const projectFolders = (options.projects ?? []).map((project) => join(project, PROJECT_AGENTS_FOLDER));
    // eslint-disable-next-line no-new
    new AgentsFiles(ctx, user ?? null, projectFolders, reread);
    if (options.watch === true) {
      followAlways(ctx, directories, reread);
    } else {
      watchFiles(ctx, directories, reread);
    }
    read();
  },
});
