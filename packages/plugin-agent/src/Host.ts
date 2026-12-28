import { existsSync } from "node:fs";

import { liveClock } from "@agent-harness/kernel";
import type { Context } from "@agent-harness/kernel";

import {
  AiAgent,
  AiAgentConfigSchema,
  operationSettings,
  type AiGraph,
  type AgentAssignment,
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
import { Compact, GENERATE } from "@agent-harness/agent/default/nodes/index";
import type { AiTokenCounter } from "@agent-harness/core/Tokens";
import { INTERNAL_HARNESS_NAME } from "@agent-harness/agent/harness/Internal";
import { AGENT_LIST, AGENT_START, APPLY_CHECKPOINTS, OPERATIONS } from "@agent-harness/core";
import type { ApplyCheckpoints, McpLoading } from "@agent-harness/core";
import { SKILLS_TOOL } from "@agent-harness/agent/SkillsTool";
import { AiPromptSchema } from "@agent-harness/core/Prompt";
import type { AiApprover } from "@agent-harness/agent/tools/Approval";
import { AiToolUnion, type IAiToolRuntime } from "@agent-harness/agent";
import type {} from "@agent-harness/plugin-harnesses/Router";
import { registryClient, resolveModel } from "@agent-harness/plugin-providers";
import type { ISkillFolderEntry } from "@agent-harness/plugin-skills/Directory";
import { RegistryToolRuntime } from "./Tools";

function holdsFile(folder: string | null, globs: readonly string[]): boolean {
  if (folder === null || !existsSync(folder)) {
    return false;
  }
  return globs.some((glob) => new Bun.Glob(glob).scanSync({ cwd: folder, onlyFiles: true }).next().done === false);
}

export function registrySkills(ctx: Context, workspace: string | null = null, names: readonly string[] | null = null): AiSkill[] {
  return ctx.skills
    .list()
    .filter(({ id }) => names === null || names.includes(id))
    .map(({ id, entry }) => {
      const folder = entry as Partial<ISkillFolderEntry>;
      const skill =
        folder.skill ??
        AiSkillSchema.parse({ name: id, description: entry.description ?? "", template: entry.render(), directory: "", allowedTools: entry.allowedTools });
      return AiSkillSchema.parse({ ...skill, name: id, loading: "on_demand" });
    })
    .filter((skill) => skill.paths.length === 0 || holdsFile(workspace, skill.paths));
}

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
      }
    } else if (event.kind === AiAgentEventKind.OperationCompleted && event.run.operation === OPERATIONS["summaries.session"].id) {
      for (const { model } of event.attempts) {
        if (model === "") {
          continue;
        }
        ctx.provenance.record({ kind: "model", registry: "models", id: model, turnId, ref });
        try {
          ctx.provenance.record({ kind: "provider", registry: "providers", id: resolveModel(ctx, model).providerId, turnId, ref });
        } catch {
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

export interface IRegistryCompaction {
  readonly overRatio?: number;
  readonly over?: number | null;
  readonly keepRecentTurns?: number;
  readonly keepRecentBatches?: number | null;
  readonly counter?: AiTokenCounter | null;
  readonly pruneToolOutputs?: boolean;
  readonly applyCheckpoints?: ApplyCheckpoints;
}

export function compactedLoop(compaction: IRegistryCompaction = {}): AiGraph {
  return defaultGraph()
    .before(
      GENERATE,
      new Compact({
        overRatio: compaction.overRatio ?? OVER_RATIO,
        over: compaction.over ?? null,
        keepRecentTurns: compaction.keepRecentTurns ?? KEEP_RECENT_TURNS,
        keepRecentBatches: compaction.keepRecentBatches === undefined ? KEEP_RECENT_BATCHES : compaction.keepRecentBatches,
        counter: compaction.counter ?? null,
        pruneToolOutputs: compaction.pruneToolOutputs ?? false,
        applyCheckpoints: compaction.applyCheckpoints ?? APPLY_CHECKPOINTS.OnThreshold,
        name: "compaction",
      }),
    )
    .named("agent-kit.compacted");
}

type McpServerLike = {
  readonly id: string;
  readonly status: string;
  readonly loading: McpLoading;
  readonly tools: readonly { readonly name: string; readonly description: string; readonly access: string }[];
};

export function mcpCatalogSource(ctx: Context): { servers(): readonly McpServerLike[] } | null {
  const mcp = ctx.get("mcp") as { servers: { list(): readonly McpServerLike[] } } | undefined;
  return mcp === undefined ? null : { servers: () => mcp.servers.list() };
}

export interface IRegistryAgentSpec {
  readonly turnTools?: IAiToolRuntime;
  readonly name: string;
  readonly model: string;
  readonly harness?: string;
  readonly instructions?: string;
  readonly note?: AiTurnNotes;
  readonly tools?: readonly string[];
  readonly skills?: readonly AiSkill[];
  readonly skillNames?: readonly string[] | null;
  readonly bootstrapSkill?: string;
  readonly workspace?: string | null;
  readonly harnessCwd?: string | null;
  /** The harness's own session to continue (a restart continuation). A harness that cannot resume starts fresh. */
  readonly harnessResume?: string | null;
  readonly approver?: AiApprover | null;
  readonly assignments?: readonly AgentAssignment[];
  /** @deprecated Use assignments. */
  readonly delegates?: readonly AgentAssignment[];
  readonly settings?: AiAgentConfigInput;
  readonly commit?: AiEventSink | null;
  readonly compaction?: IRegistryCompaction | boolean;
  readonly graph?: AiGraph | null;
  readonly provenance?: boolean;
  readonly redactToolResults?: IAiRedactor | null;
}

export async function registryAgent(ctx: Context, spec: IRegistryAgentSpec): Promise<AiAgent> {
  const harnessId = spec.harness ?? INTERNAL_HARNESS_NAME;
  const cwd = spec.harnessCwd ?? spec.workspace ?? process.cwd();
  const harness = await ctx.harnessRouter.harnessFor(harnessId, { cwd, model: spec.model, ...(spec.harnessResume ? { resume: spec.harnessResume } : {}) });
  const assignments = spec.assignments ?? spec.delegates ?? [];
  let graph: AiGraph | null = null;
  if (harness === null && spec.compaction !== false) {
    const settings = AiAgentConfigSchema.parse(spec.settings ?? {});
    const { options } = operationSettings(settings.operations, OPERATIONS["compaction.context"].id);
    graph = compactedLoop({
      over: options.summarize_over_tokens,
      overRatio: options.over_ratio,
      ...(spec.compaction === true ? {} : spec.compaction),
    });
  }
  const registered = new RegistryToolRuntime(ctx, spec.tools ?? null);
  const tools = spec.turnTools === undefined ? registered : new AiToolUnion([registered, spec.turnTools]);
  const extraSkills = spec.skills ?? [];
  const extraSkillNames = new Set(extraSkills.map((skill) => skill.name));
  const agent = new AiAgent(spec.name, {
    model: spec.model,
    client: registryClient(ctx),
    clock: liveClock(ctx),
    tools: spec.redactToolResults === undefined || spec.redactToolResults === null
      ? tools
      : new ScreenedRuntime(tools, spec.redactToolResults),
    skills: [
      ...registrySkills(ctx, spec.workspace ?? null, spec.bootstrapSkill === undefined ? spec.skillNames ?? null : null)
        .filter((skill) => !extraSkillNames.has(skill.name))
        .map((skill) => skill.name === spec.bootstrapSkill ? AiSkillSchema.parse({ ...skill, loading: "inline" }) : skill),
      ...extraSkills.map((skill) => skill.name === spec.bootstrapSkill ? AiSkillSchema.parse({ ...skill, loading: "inline" }) : skill),
    ],
    catalog: mcpCatalogSource(ctx),
    progressive: spec.bootstrapSkill !== undefined,
    harness,
    prompts: registryPromptSource(ctx),
    ...(graph === null ? {} : { graph }),
    ...(spec.instructions === undefined ? {} : { instructions: spec.instructions }),
    ...(spec.note === undefined ? {} : { note: spec.note }),
    ...(spec.approver === undefined ? {} : { approver: spec.approver }),
    ...(spec.settings === undefined ? {} : { settings: spec.settings }),
    ...(spec.commit === undefined ? {} : { commit: spec.commit }),
    ...(spec.graph === undefined || spec.graph === null ? {} : { graph: spec.graph }),
    assignments,
  });
  if (spec.provenance !== false) {
    agent.onEvent(provenanceSink(ctx, ctx.harnessRouter.route(harnessId).id, assignments.flatMap((assignment) => (assignment.grouped === true ? [assignment.name, AGENT_LIST, AGENT_START] : [assignment.name]))));
  }
  return agent;
}
