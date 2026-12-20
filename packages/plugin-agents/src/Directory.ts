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
import agha from "../../../config/agents/agha.agent.yaml" with { type: "text" };
import orchestrator from "../../../config/agents/orchestrator.agent.yaml" with { type: "text" };
import researcher from "../../../config/agents/researcher.agent.yaml" with { type: "text" };
import reviewer from "../../../config/agents/reviewer.agent.yaml" with { type: "text" };
import webResearcher from "../../../config/agents/web-researcher.agent.yaml" with { type: "text" };
import { AGENT_FILE_SUFFIX, PROJECT_AGENTS_FOLDER, agentEntryOf, agentIdOf, agentKeyOf, agentSnapshot, canEditScope, instructionsFileTextOf, shadowAgents } from "./Resolve";
import type { IAgentRead, IAgentWarning } from "./Resolve";
import { takeOwnWrite } from "./Write";

declare module "@deepseek-ai/cordis" {
  interface Context {
    agentsFiles: AgentsFiles;
  }
  interface Events {
    "agents/refused"(refusal: IAgentRefusal): void;
    "agents/warned"(warning: IAgentRefusal): void;
  }
}

export interface IAgentRefusal {
  readonly path: string;
  readonly message: string;
}

export const AGENTS_DIR_ENV = "AGENT_HARNESS_AGENTS_DIR";

export class AgentsFiles extends Service {
  constructor(
    ctx: Context,
    readonly user: string | null,
    readonly projects: readonly string[],
    private readonly reread: () => void,
  ) {
    super(ctx, "agentsFiles");
  }

  refresh(): void {
    this.reread();
  }
}

export interface IAgentsDirectoryOptions {
  readonly user?: string;
  readonly projects?: readonly string[];
  readonly shipped?: boolean;
  readonly bundles?: Readonly<Record<string, string>>;
  readonly watch?: boolean;
  readonly create?: boolean;
}

const SHIPPED: Readonly<Record<string, string>> = { agha, builder, "code-reviewer": codeReviewer, "computer-operator": computerOperator, explorer, orchestrator, researcher, reviewer, "web-researcher": webResearcher };

type Source = { readonly directory: string; readonly scope: AgentScope; readonly bundle?: string };

type Held = { readonly text: string; readonly read: IAgentRead; readonly warnings: readonly IAgentWarning[] };

const reason = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const isFolder = (path: string): boolean => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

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
    }
  }
  ctx.effect(() => () => {
    clearTimeout(timer);
    for (const watcher of watchers.splice(0)) {
      watcher.close();
    }
  });
}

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
