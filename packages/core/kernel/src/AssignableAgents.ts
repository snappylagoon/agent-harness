import type { Context } from "@deepseek-ai/cordis";

export interface IAssignmentOfferScope {
  readonly sessionId: string;
  readonly projectId: string | null;
  readonly agentId: string;
  readonly leadId: string | null;
}

export interface IAssignmentOptions {
  readonly issue?: "optional" | "required";
  readonly taskFolder?: "optional";
}

export interface IAssignableAgentsEntry {
  readonly agents?: readonly string[] | "*";
  readonly options: (scope: IAssignmentOfferScope, signal: AbortSignal) => IAssignmentOptions | undefined | Promise<IAssignmentOptions | undefined>;
}

export interface IPluginAssignableAgentsSpec extends IAssignableAgentsEntry {
  readonly id: string;
}

export function pickAssignmentOptions(value: unknown): IAssignmentOptions {
  if (typeof value !== "object" || value === null) return {};
  const { issue, taskFolder } = value as Record<string, unknown>;
  return {
    ...(issue === "optional" || issue === "required" ? { issue } : {}),
    ...(taskFolder === "optional" ? { taskFolder } : {}),
  };
}

function registerOptions(ctx: Context, spec: IPluginAssignableAgentsSpec, registry: Context["assignableAgents"]): () => void {
  if (Array.isArray(spec.agents) && (spec.agents.length === 0 || spec.agents.some((id) => id === ""))) {
    throw new Error("assignment options: agents must be a non-empty list of non-empty catalog ids, or '*'");
  }
  const row = (ctx.fiber as { entry?: { id: string } }).entry?.id ?? "host";
  const id = `plugin:${row}:${spec.id.replace(/^(?:plugin|builtin):/, "")}`;
  return registry.register(id, { ...(spec.agents === undefined ? {} : { agents: spec.agents }), options: spec.options }, ctx);
}

export function registerAssignmentOptions(ctx: Context, spec: IPluginAssignableAgentsSpec): () => void {
  return registerOptions(ctx, spec, ctx.assignableAgents);
}

// Public compatibility for existing plugins.
export type IDelegateOfferScope = IAssignmentOfferScope;
export type IDelegateOptions = IAssignmentOptions;
export type IDelegatesEntry = IAssignableAgentsEntry;
export type IPluginDelegatesSpec = IPluginAssignableAgentsSpec;
export const pickDelegateOptions = pickAssignmentOptions;
export function registerDelegateOptions(ctx: Context, spec: IPluginDelegatesSpec): () => void {
  return registerOptions(ctx, spec, ctx.delegates);
}
