import { existsSync } from "node:fs";

import { liveClock } from "@agent-harness/kernel";
import type { Context } from "@agent-harness/kernel";

import {
  AiAgent,
  type AiGraph,
  type AiDelegate,
  type AiAgentEvent,
  AiSkillSchema,
  type AiSkill,
  type IPromptSource,
  ScreenedRuntime,
  type AiTurnNotes,
  type IAiRedactor,
  AiAgentEventKind,
} from "@agent-harness/agent";
import type { AiAgentConfigInput } from "@agent-harness/agent/Agent";
import type { AiEventSink } from "@agent-harness/agent/events/Emitter";
import { defaultGraph } from "@agent-harness/agent/default/graphs/index";
import { KEEP_RECENT_BATCHES, KEEP_RECENT_TURNS, OVER_RATIO } from "@agent-harness/agent/default/Defaults";
import { GENERATE, Summarize } from "@agent-harness/agent/default/nodes/index";
import type { AiTokenCounter } from "@agent-harness/core/Tokens";
import { INTERNAL_HARNESS_NAME } from "@agent-harness/agent/harness/Internal";
import { OPERATIONS } from "@agent-harness/core";
import type { McpLoading } from "@agent-harness/core";
import { SKILLS_TOOL } from "@agent-harness/agent/SkillsTool";
import { AiPromptSchema } from "@agent-harness/core/Prompt";
import type { AiApprover } from "@agent-harness/agent/tools/Approval";
import { AiToolUnion, type IAiToolRuntime } from "@agent-harness/agent";
import type {} from "@agent-harness/plugin-harnesses/Router";
import { registryClient, resolveModel } from "@agent-harness/plugin-providers";
import type { ISkillFolderEntry } from "@agent-harness/plugin-skills/Directory";
import { RegistryToolRuntime } from "./Tools";

/** Whether a file of `folder` matches one of `globs`. */
function holdsFile(folder: string | null, globs: readonly string[]): boolean {
  if (folder === null || !existsSync(folder)) {
    return false;
  }
  return globs.some((glob) => new Bun.Glob(glob).scanSync({ cwd: folder, onlyFiles: true }).next().done === false);
}

/**
 * The skills mounted now, as the loop loads them (on demand, through the `skills` tool). A skill with `paths` is offered only when the
 * session's working folder (`workspace`) holds a file that matches one of them. `names` selects: only the skills of the registry whose id
 * is listed are mounted (null: all, as before); it applies before the `paths` check, and an id the registry lacks is simply not there.
 */
export function registrySkills(ctx: Context, workspace: string | null = null, names: readonly string[] | null = null): AiSkill[] {
  return ctx.skills
    .list()
    .filter(({ id }) => names === null || names.includes(id))
    .map(({ id, entry }) => {
      const folder = entry as Partial<ISkillFolderEntry>;
      const skill =
        folder.skill ??
        AiSkillSchema.parse({ name: id, description: entry.description ?? "", template: entry.render(), directory: "" });
      return AiSkillSchema.parse({ ...skill, name: id, loading: "on_demand" });
    })
    .filter((skill) => skill.paths.length === 0 || holdsFile(workspace, skill.paths));
}

/**
 * The prompts of the `prompts` registry as the operations read them: asked at each call, so an edit of `config/prompts` shows
 * in the next operation with no restart. An entry with no parameters is plain text; otherwise it is a prompt that declares them.
 */
export function registryPromptSource(ctx: Context): IPromptSource {
  return {
    get(operation) {
      const entry = ctx.get("prompts")?.get(operation);
      if (entry === undefined) {
        return null;
      }
      if (entry.parameters.length === 0) {
        return entry.template;
      }
      const parsed = AiPromptSchema.safeParse({
        name: `config.${operation}`,
        description: entry.description ?? "",
        template: entry.template,
        parameters: entry.parameters,
      });
      return parsed.success ? parsed.data : null;
    },
  };
}

/**
 * Notes who serves each call, as it is made: the kernel resolves the registry entry to its plugin row and bundle and announces
 * `provenance/recorded`. A request names the harness, a model call the model and its provider, a tool call the tool (or the
 * skill the `skills` tool loads); `own` are the tools the agent has of itself (a sub-agent), which no plugin provides.
 */
export function provenanceSink(ctx: Context, harness: string, own: readonly string[] = []): AiEventSink {
  return (event: AiAgentEvent): void => {
    const ref = event.id;
    const turnId = event.turnId;
    if (event.kind === AiAgentEventKind.RequestReceived) {
      ctx.provenance.record({ kind: "harness", registry: "harnesses", id: harness, turnId, ref });
    } else if (event.kind === AiAgentEventKind.ModelRequested) {
      ctx.provenance.record({ kind: "model", registry: "models", id: event.address, turnId, ref });
      try {
        ctx.provenance.record({ kind: "provider", registry: "providers", id: resolveModel(ctx, event.address).providerId, turnId, ref });
      } catch {
        // an unresolved model is already recorded as served by no plugin
      }
    } else if (event.kind === AiAgentEventKind.OperationCompleted && event.run.operation === OPERATIONS["summaries.session"].id) {
      // the side call that wrote a summary is a model call too: which model, and which plugin served it
      for (const { model } of event.attempts) {
        if (model === "") {
          continue;
        }
        ctx.provenance.record({ kind: "model", registry: "models", id: model, turnId, ref });
        try {
          ctx.provenance.record({ kind: "provider", registry: "providers", id: resolveModel(ctx, model).providerId, turnId, ref });
        } catch {
          // an unresolved model is already recorded as served by no plugin
        }
      }
    } else if (event.kind === AiAgentEventKind.ToolStarted) {
      const name = event.call.name;
      if (name === SKILLS_TOOL) {
        ctx.provenance.record({ kind: "skill", registry: "skills", id: String(event.call.input["skill_name"] ?? ""), turnId, ref });
      } else if (own.includes(name)) {
        ctx.provenance.record({ kind: "own", registry: "tools", id: name, turnId, ref });
      } else {
        ctx.provenance.record({ kind: "tool", registry: "tools", id: name, turnId, ref });
      }
    }
  };
}

/** How a registry-built agent that runs our own loop keeps its conversation inside its model's window (`docs/COMPACTION.md`). */
export interface IRegistryCompaction {
  /** The share of the model's context window the conversation may fill before it is summarised (default 0.7). */
  readonly overRatio?: number;
  /** A fixed token count as well: the lower of the two applies. */
  readonly over?: number | null;
  readonly keepRecentTurns?: number;
  readonly keepRecentBatches?: number | null;
  /** A real tokenizer for what the provider has not counted. */
  readonly counter?: AiTokenCounter | null;
}

/** The default loop with a `Summarize` before each model call (the node does nothing until the window is nearly full). */
export function compactedLoop(compaction: IRegistryCompaction = {}): AiGraph {
  return defaultGraph()
    .before(
      GENERATE,
      new Summarize({
        overRatio: compaction.overRatio ?? OVER_RATIO,
        over: compaction.over ?? null,
        keepRecentTurns: compaction.keepRecentTurns ?? KEEP_RECENT_TURNS,
        keepRecentBatches: compaction.keepRecentBatches === undefined ? KEEP_RECENT_BATCHES : compaction.keepRecentBatches,
        counter: compaction.counter ?? null,
        name: "compaction",
      }),
    )
    .named("agent-kit.compacted");
}

/** What the lazy catalog reads of an MCP server (`McpServerView` has all of it). */
type McpServerLike = {
  readonly id: string;
  readonly status: string;
  readonly loading: McpLoading;
  readonly tools: readonly { readonly name: string; readonly description: string; readonly access: string }[];
};

/**
 * The MCP servers of the `mcp-servers` plugin, as the lazy catalog reads them (`agent/Catalog.ts`): what is connected now, with each
 * server's `loading`. `null` when the plugin is not mounted, so the agent has no catalog and offers every tool as before.
 */
export function mcpCatalogSource(ctx: Context): { servers(): readonly McpServerLike[] } | null {
  const mcp = ctx.get("mcp") as { servers: { list(): readonly McpServerLike[] } } | undefined;
  return mcp === undefined ? null : { servers: () => mcp.servers.list() };
}

export interface IRegistryAgentSpec {
  /** Trusted generation-owned tools; composed through the existing permission and redaction runtime. */
  readonly turnTools?: IAiToolRuntime;
  readonly name: string;
  /** A model address in the `models` registry (`<provider>:<id>`). */
  readonly model: string;
  /** A harness id of the `harnesses` registry; default: our own loop. */
  readonly harness?: string;
  readonly instructions?: string;
  /** A fact told in the turn's user message when it changed, never in the system text (the host's given folders). */
  readonly note?: AiTurnNotes;
  /** Which registry tools it may use (ids); default every tool mounted. */
  readonly tools?: readonly string[];
  /** Skills rendered whole into the system text, beside the mounted ones (which load on demand): the host's per-session `workspace` piece. */
  readonly skills?: readonly AiSkill[];
  /** Which skills of the `skills` registry are mounted, by id (an agent's selection); default (`null`): every one. */
  readonly skillNames?: readonly string[] | null;
  /** The session's working folder: a skill with `paths` is offered only when a file in it matches, and used as a harness's `cwd` unless `harnessCwd` overrides it. Left out: such skills are not offered. */
  readonly workspace?: string | null;
  /** The working directory handed to the harness (`cwd`), overriding `workspace` (e.g. a single-repo project's linked checkout or worktree). */
  readonly harnessCwd?: string | null;
  readonly approver?: AiApprover | null;
  readonly delegates?: readonly AiDelegate[];
  readonly settings?: AiAgentConfigInput;
  /** The journal of a session turn: the agent commits through it. */
  readonly commit?: AiEventSink | null;
  /**
   * Compaction of the conversation, for an agent on our own loop: on by default (a conversation that fills its model's window
   * is otherwise refused), `false` switches it off. A CLI harness runs its own loop and compacts itself: this does not apply.
   */
  readonly compaction?: IRegistryCompaction | boolean;
  /** The loop's graph, when it is not the default (a session type's: facts kept and recalled). Only for our own loop. */
  readonly graph?: AiGraph | null;
  /** Provenance goes to the kernel's hook (default true). */
  readonly provenance?: boolean;
  /** Screens every completed tool result before the model reads it (`tool.redacted` says what was taken out): the secrets redactor, a PII scrubber. Default: none. */
  readonly redactToolResults?: IAiRedactor | null;
}

/**
 * An agent built from the registries and nothing else: its model and provider from `models` and `providers`, its tools from
 * `tools`, its skills from `skills`, its loop from `harnesses` through the router. Build one per turn (a session's agent source
 * does), and it reaches whatever is mounted at that moment; its tool runtime and client keep reading the registries while it runs.
 */
export async function registryAgent(ctx: Context, spec: IRegistryAgentSpec): Promise<AiAgent> {
  const harnessId = spec.harness ?? INTERNAL_HARNESS_NAME;
  const cwd = spec.harnessCwd ?? spec.workspace ?? process.cwd();
  const harness = await ctx.harnessRouter.harnessFor(harnessId, { cwd, model: spec.model });
  const delegates = spec.delegates ?? [];
  // only our own loop has a graph to put the node in
  const graph = harness === null && spec.compaction !== false ? compactedLoop(spec.compaction === true ? {} : spec.compaction) : null;
  const registered = new RegistryToolRuntime(ctx, spec.tools ?? null);
  const tools = spec.turnTools === undefined ? registered : new AiToolUnion([registered, spec.turnTools]);
  const agent = new AiAgent(spec.name, {
    model: spec.model,
    client: registryClient(ctx),
    clock: liveClock(ctx),
    tools: spec.redactToolResults === undefined || spec.redactToolResults === null
      ? tools
      : new ScreenedRuntime(tools, spec.redactToolResults),
    skills: [...registrySkills(ctx, spec.workspace ?? null, spec.skillNames ?? null), ...(spec.skills ?? [])],
    catalog: mcpCatalogSource(ctx),
    harness,
    prompts: registryPromptSource(ctx),
    ...(graph === null ? {} : { graph }),
    ...(spec.instructions === undefined ? {} : { instructions: spec.instructions }),
    ...(spec.note === undefined ? {} : { note: spec.note }),
    ...(spec.approver === undefined ? {} : { approver: spec.approver }),
    ...(spec.settings === undefined ? {} : { settings: spec.settings }),
    ...(spec.commit === undefined ? {} : { commit: spec.commit }),
    ...(spec.graph === undefined || spec.graph === null ? {} : { graph: spec.graph }),
    delegates,
  });
  if (spec.provenance !== false) {
    agent.onEvent(provenanceSink(ctx, ctx.harnessRouter.route(harnessId).id, delegates.map((delegate) => delegate.name)));
  }
  return agent;
}
