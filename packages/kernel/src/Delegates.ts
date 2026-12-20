import type { Context } from "@deepseek-ai/cordis";

export interface IDelegateOfferScope {
  readonly sessionId: string;
  readonly projectId: string | null;
  readonly agentId: string;
  readonly leadId: string | null;
}

export interface IDelegateOptions {
  readonly issue?: "optional" | "required";
  readonly taskFolder?: "optional";
}

export interface IDelegatesEntry {
  readonly agents?: readonly string[] | "*";
  readonly options: (scope: IDelegateOfferScope, signal: AbortSignal) => IDelegateOptions | undefined | Promise<IDelegateOptions | undefined>;
}

export interface IPluginDelegatesSpec extends IDelegatesEntry {
  readonly id: string;
}

export function pickDelegateOptions(value: unknown): IDelegateOptions {
  if (typeof value !== "object" || value === null) return {};
  const { issue, taskFolder } = value as Record<string, unknown>;
  return {
    ...(issue === "optional" || issue === "required" ? { issue } : {}),
    ...(taskFolder === "optional" ? { taskFolder } : {}),
  };
}

export function registerDelegateOptions(ctx: Context, spec: IPluginDelegatesSpec): () => void {
  if (Array.isArray(spec.agents) && (spec.agents.length === 0 || spec.agents.some((id) => id === ""))) {
    throw new Error("delegate options: agents must be a non-empty list of non-empty catalog ids, or '*'");
  }
  const row = (ctx.fiber as { entry?: { id: string } }).entry?.id ?? "host";
  const id = `plugin:${row}:${spec.id.replace(/^(?:plugin|builtin):/, "")}`;
  return ctx.delegates.register(id, { ...(spec.agents === undefined ? {} : { agents: spec.agents }), options: spec.options }, ctx);
}
