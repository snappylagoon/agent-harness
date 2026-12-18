import type { Context } from "@deepseek-ai/cordis";

/** What the host tells the plugin about one offer. It never holds a tenant, a caller, a config or a definition. */
export interface IDelegateOfferScope {
  /** The lead's session. */
  readonly sessionId: string;
  /** The lead's bound project; null: no project. */
  readonly projectId: string | null;
  /** The catalog id of the delegate. */
  readonly agentId: string;
  /** The catalog id of the lead agent. */
  readonly leadId: string | null;
}

/** The patch. Strict: an unknown key is dropped at run by the host. */
export interface IDelegateOptions {
  readonly issue?: "optional" | "required";
  readonly taskFolder?: "optional";
}

export interface IDelegatesEntry {
  /** Catalog ids this entry applies to; "*" (default) means every catalog delegate. */
  readonly agents?: readonly string[] | "*";
  /** Called once per delegate per turn start (not per call). Returning nothing leaves the options as they are. */
  readonly options: (scope: IDelegateOfferScope, signal: AbortSignal) => IDelegateOptions | undefined | Promise<IDelegateOptions | undefined>;
}

/** What a plugin hands to `registerDelegateOptions`. */
export interface IPluginDelegatesSpec extends IDelegatesEntry {
  /** Local id; the registry id is `plugin:<row>:<id>`. */
  readonly id: string;
}

/** Keep only the known keys with a known value; anything else gives `{}`. */
export function pickDelegateOptions(value: unknown): IDelegateOptions {
  if (typeof value !== "object" || value === null) return {};
  const { issue, taskFolder } = value as Record<string, unknown>;
  return {
    ...(issue === "optional" || issue === "required" ? { issue } : {}),
    ...(taskFolder === "optional" ? { taskFolder } : {}),
  };
}

/**
 * Register a plugin's delegate options in the `delegates` registry for the life of `ctx` (they go when the plugin unmounts).
 * The id gets exactly one `plugin:<row>:` prefix (a given `plugin:` or `builtin:` prefix is stripped). The registry gate needs
 * `delegate_options` (throws `capability_denied`; default closed). An `agents` list that is empty or holds an empty id is refused.
 */
export function registerDelegateOptions(ctx: Context, spec: IPluginDelegatesSpec): () => void {
  if (Array.isArray(spec.agents) && (spec.agents.length === 0 || spec.agents.some((id) => id === ""))) {
    throw new Error("delegate options: agents must be a non-empty list of non-empty catalog ids, or '*'");
  }
  const row = (ctx.fiber as { entry?: { id: string } }).entry?.id ?? "host";
  const id = `plugin:${row}:${spec.id.replace(/^(?:plugin|builtin):/, "")}`;
  return ctx.delegates.register(id, { ...(spec.agents === undefined ? {} : { agents: spec.agents }), options: spec.options }, ctx);
}
