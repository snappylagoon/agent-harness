import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { liveClock, AiSkillSchema, AiPromptSchema, AiAgentEventKind, OPERATIONS, INTERNAL_HARNESS_NAME } from "@agent-harness/plugin-sdk";
import type { Context, HarnessRouter, AiAgent, AiGraph, AgentAssignment, AiAgentEvent, AiSkill, IPromptSource, AiTurnNotes, IAiRedactor, AiAgentConfigInput, AiEventSink, AiTokenCounter, ApplyCheckpoints, McpLoading, AiApprover, IAiToolRuntime } from "@agent-harness/plugin-sdk";
import { getAgentBindings } from "./HostBindings";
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
      const folder = entry as { readonly skill?: AiSkill };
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
  const { resolveModel, SKILLS_TOOL } = getAgentBindings();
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
    } else if (event.kind === AiAgentEventKind.OperationCompleted && event.run.operation === OPERATIONS["compaction.context"].id) {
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
  /** The harness's own session/thread to resume, selected from the session/timeline/harness mapping. */
  readonly harnessResume?: string | null;
  /** The cwd that created the native session; a mismatch forces a fresh session. */
  readonly harnessResumeCwd?: string | null;
  readonly harnessSessionId?: string;
  readonly harnessTimelineId?: string;
  /** Previous transcript marker for a target native session's context delta. */
  readonly harnessReplayFromMessageId?: string | null;
  /** True for an explicit replay setting or a required cross-harness handoff. */
  readonly harnessReplayHistory?: boolean;
  readonly approver?: AiApprover | null;
  readonly assignments?: readonly AgentAssignment[];
  /** @deprecated Use assignments. */
  readonly delegates?: readonly AgentAssignment[];
  readonly settings?: AiAgentConfigInput;
  readonly commit?: AiEventSink | null;
  /** false: this agent never compacts. It does by default, with the settings in `settings`. */
  readonly compaction?: boolean;
  readonly graph?: AiGraph | null;
  readonly provenance?: boolean;
  readonly redactToolResults?: IAiRedactor | null;
}

export async function registryAgent(ctx: Context, spec: IRegistryAgentSpec): Promise<AiAgent> {
  const { AiAgent, AiAgentConfigSchema, operationSettings, AiToolUnion, ScreenedRuntime, registryClient, AGENT_LIST, AGENT_START } = getAgentBindings();
  const harnessId = spec.harness ?? INTERNAL_HARNESS_NAME;
  const cwd = spec.harnessCwd ?? spec.workspace ?? process.cwd();
  const harnessRouter = ctx.get("harnessRouter") as HarnessRouter;
  const harness = await harnessRouter.harnessFor(harnessId, {
    cwd,
    model: spec.model,
    ...(spec.harnessResume ? { resume: spec.harnessResume } : {}),
    ...(spec.harnessResumeCwd ? { resumeCwd: spec.harnessResumeCwd } : {}),
    ...(spec.harnessSessionId === undefined ? {} : { agentHarnessSessionId: spec.harnessSessionId }),
    ...(spec.harnessTimelineId === undefined ? {} : { agentHarnessTimelineId: spec.harnessTimelineId }),
    ...(spec.harnessReplayFromMessageId === undefined ? {} : { replayFromMessageId: spec.harnessReplayFromMessageId }),
    ...(spec.harnessReplayHistory === undefined ? {} : { replayHistory: spec.harnessReplayHistory }),
  });
  const assignments = spec.assignments ?? spec.delegates ?? [];
  const given = (spec.settings ?? {}) as { readonly operations?: { readonly compaction?: object } };
  const settings =
    spec.compaction !== false
      ? spec.settings
      : ({ ...given, operations: { ...given.operations, compaction: { ...given.operations?.compaction, enabled: false } } } as AiAgentConfigInput);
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
    ...(spec.instructions === undefined ? {} : { instructions: spec.instructions }),
    ...(spec.note === undefined ? {} : { note: spec.note }),
    ...(spec.approver === undefined ? {} : { approver: spec.approver }),
    ...(settings === undefined ? {} : { settings }),
    ...(spec.commit === undefined ? {} : { commit: spec.commit }),
    ...(spec.graph === undefined || spec.graph === null ? {} : { graph: spec.graph }),
    assignments,
  });
  if (spec.provenance !== false) {
    agent.onEvent(provenanceSink(ctx, harnessRouter.route(harnessId).id, assignments.flatMap((assignment) => (assignment.grouped === true ? [assignment.name, AGENT_LIST, AGENT_START] : [assignment.name]))));
  }
  return agent;
}
