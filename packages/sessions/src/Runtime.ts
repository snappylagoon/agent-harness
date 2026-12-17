import {
  AiAgent,
  type AiAgentOptions,
  type AiAgentIdentity,
  AiHarnessRegistry,
  AiAgentConfigSchema,
  AiShellProfile,
  aiAgentConfigOverriddenBy,
  type AiAgentConfig,
} from "@agent-harness/agent";
import type { AiEventSink } from "@agent-harness/agent/events/Emitter";
import { builtAgent } from "./Agents";
import type { AgentForOptions, BuiltAgent, IAgentSource } from "./Agents";
import { graphKind } from "./graphs";
import type { Session } from "./records/Session";
import type { SessionConfig } from "./records/Settings";
import { cappedOutput } from "./SettingsLadder";
import { INTERNAL_HARNESS_NAME } from "@agent-harness/agent/harness/Internal";

/**
 * `SessionAgentSource`: the agent of a turn, built from the agent definition and the type runtime.
 *
 * A session type says how its sessions run an agent (`SessionRuntime`: the session graph and the harness). The platform
 * says what the agent is (its identity, model, tools, instructions, its own harness): that is an `AgentDefinition`, a
 * function of the session. The source puts them together:
 *
 *     const parts = await definition(session, config);              // what the agent is: the client's definition
 *     const harness = runtime.harness ?? parts.harness ?? "internal";
 *     const graph = kind.graphFor(config.graph);                     // only when the harness runs our graph
 *     const agent = new AiAgent(parts.identity, { client: parts.client, ...parts.agent, harness, graph, commit });
 *
 * A harness is built through the registry the deployment gives (`AiHarnessRegistry`): `internal` builds nothing, and the
 * agent runs its own graph; any other runs its own loop, and then no graph is given, because it would have none to run.
 * What the graph would have done around the loop (a title, the facts to keep) is then done after the turn, as runs (`services/SessionSideCalls.ts`).
 */

export const INTERNAL = INTERNAL_HARNESS_NAME;
/** What the source decides: a definition does not give them. */
const OURS = ["graph", "harness", "commit"] as const;

/**
 * The agent's own instructions, then the session type's or the session's text (a session's replaces its type's: it is one
 * setting, and the ladder gives the nearest). A turn's own `instructions` replaces all of it.
 */
export function layered(own: string | null | undefined, text: string | null | undefined): string | null {
  const joined = [own, text].filter((part): part is string => part !== null && part !== undefined && part !== "").join("\n\n");
  return joined === "" ? null : joined;
}

/** What an agent definition gives for one session: the agent as the platform defines it. */
export type AgentParts = {
  readonly identity: AiAgentIdentity | string;
  /** The client the agent generates with (`IAiGenerator`). */
  readonly client: unknown;
  /** The rest of the `AiAgent` options: model, tools, settings, approver. */
  readonly agent: Readonly<Record<string, unknown>>;
  /** The definition's own harness, used when the type names none. */
  readonly harness: string | null;
  /** A CLI's `cwd` and `model`, Strands' `scrubPii` ... */
  readonly harnessOptions: Readonly<Record<string, unknown>>;
  /** The client's revision of the agent (opaque): kept on the turn. */
  readonly revision: string | null;
  /** What can be edited later (instructions, a template revision). */
  readonly definition: Readonly<Record<string, unknown>>;
};

/** `AgentParts` with its defaults (the Python dataclass's constructor). */
export function agentParts(
  init: Pick<AgentParts, "identity" | "client"> & Partial<Omit<AgentParts, "identity" | "client">>,
): AgentParts {
  return { agent: {}, harness: null, harnessOptions: {}, revision: null, definition: {}, ...init };
}

export type AgentDefinition = (session: Session | null, config: SessionConfig) => AgentParts | Promise<AgentParts>;

/** Builds the agent: `AiAgent`, or one whose loop runs elsewhere. */
export type MakeAgent = (identity: AiAgentIdentity | string, options: AiAgentOptions) => AiAgent;

const makeAiAgent: MakeAgent = (identity, options) => new AiAgent(identity, options);

function configOf(own: unknown): AiAgentConfig {
  return AiAgentConfigSchema.parse(own ?? {});
}

/**
 * The agent's own settings with the session type's limits (`config.agent.budget`) laid over them, so a type can raise a limit
 * or switch it off (`maxSteps: null`). A turn's request is narrowed against the result (`aiAgentConfigNarrowedBy`), so a call
 * can only go lower. Without this the agent's own limit (10 steps by default) would cap whatever the type says.
 */
export function withTypeLimits(own: unknown, config: SessionConfig): AiAgentConfig {
  const base = configOf(own);
  return config.agent?.budget === undefined
    ? base
    : aiAgentConfigOverriddenBy(base, AiAgentConfigSchema.parse({ budget: config.agent.budget }));
}

const union = (a: readonly string[] | undefined, b: readonly string[] | undefined): string[] | undefined => (a === undefined && b === undefined ? undefined : [...new Set([...(a ?? []), ...(b ?? [])])]);

/**
 * The agent's own settings with the permissions of the session's settings (its type's layer with its own over it) laid over them: the mode and the allow rules are
 * the layer's when it sets them, so a person who chose Full access or Auto decide for a session (an operator's right: `widenings`) really widens what the agent asks,
 * while the deny rules, the ask rules and the denied commands of the agent and of the layer are both kept. A turn's request is then narrowed against the result, so a
 * call can only go stricter. Without this the agent's own mode is a ceiling the session can never leave, and its choice fails the turn (`permissions_not_allowed`).
 */
export function withLayerPermissions(own: unknown, config: SessionConfig): AiAgentConfig {
  const base = configOf(own);
  const layer = config.agent?.permissions;
  if (layer === undefined) {
    return base;
  }
  const held = base.permissions ?? {};
  const merged = {
    ...held,
    ...(layer.mode === undefined ? {} : { mode: layer.mode }),
    ...(layer.autonomous === undefined ? {} : { autonomous: layer.autonomous }),
    ...(layer.allow === undefined ? {} : { allow: layer.allow }),
    ...(union(held.ask, layer.ask) === undefined ? {} : { ask: union(held.ask, layer.ask) }),
    ...(union(held.deny, layer.deny) === undefined ? {} : { deny: union(held.deny, layer.deny) }),
    ...(union(held.denyCommands, layer.denyCommands) === undefined ? {} : { denyCommands: union(held.denyCommands, layer.denyCommands) }),
  };
  // read_only is kept from either side: a layer may set it, never clear it
  const shellProfile = held.shellProfile === AiShellProfile.ReadOnly || layer.shellProfile === AiShellProfile.ReadOnly ? AiShellProfile.ReadOnly : (layer.shellProfile ?? held.shellProfile);
  return AiAgentConfigSchema.parse({ ...base, permissions: { ...merged, ...(shellProfile === undefined ? {} : { shellProfile }) } });
}

export class SessionAgentSource implements IAgentSource {
  private readonly definition: AgentDefinition;
  private readonly harnesses: AiHarnessRegistry;
  private readonly make: MakeAgent;

  constructor(definition: AgentDefinition, harnesses: AiHarnessRegistry | null = null, options: { readonly make?: MakeAgent } = {}) {
    this.definition = definition;
    this.harnesses = harnesses ?? AiHarnessRegistry.default();
    this.make = options.make ?? makeAiAgent;
  }

  async agentFor(session: Session, config: SessionConfig, options: AgentForOptions): Promise<BuiltAgent> {
    const parts = await this.definition(session, config);
    const taken = OURS.filter((name) => name in parts.agent).sort();
    if (taken.length > 0) {
      throw new Error(`an agent definition does not give ${taken.join(", ")}: the session type decides them`);
    }
    // session > type runtime > agent definition > internal (config.harness is the session's: all there is when the type has no runtime)
    const name = config.harness ?? options.runtime?.harness ?? parts.harness ?? INTERNAL;
    if (!this.harnesses.has(name)) {
      throw new Error(`no harness '${name}': this deployment has ${this.harnesses.names().join(", ")}`);
    }
    const harness = this.harnesses.build(name, parts.harnessOptions);
    const kind = options.runtime !== null && options.runtime !== undefined ? graphKind(options.runtime.graph) : null;
    const runsOurGraph = harness === null;
    const graph =
      kind !== null && kind.graphFor !== null && runsOurGraph ? kind.graphFor(config) : null;
    const given: Record<string, unknown> = {
      ...parts.agent,
      instructions: layered(parts.agent["instructions"] as string | null | undefined, config.instructions?.text),
    };
    // a type may let its sessions suspend: a request cannot widen the agent
    if (config.agent?.wait !== undefined) {
      given["settings"] = aiAgentConfigOverriddenBy(
        configOf(given["settings"]),
        AiAgentConfigSchema.parse({ wait: config.agent.wait }),
      );
    }
    // a turn a reaction woke asks for the binding's access: the agent's own default is that access, so the request is not above it (nothing is asked: the turn is autonomous)
    if (options.wake !== undefined) {
      given["settings"] = aiAgentConfigOverriddenBy(
        configOf(given["settings"]),
        AiAgentConfigSchema.parse({ approvals: { autoApprove: options.wake.access } }),
      );
    }
    given["settings"] = withLayerPermissions(withTypeLimits(given["settings"], config), config);
    // the type's: an agent asking more runs at it
    const ceiling = config.limits?.maxOutputTokens;
    if (ceiling !== undefined && ceiling !== null) {
      given["settings"] = cappedOutput(configOf(given["settings"]), ceiling, { own: true });
    }
    const agent = this.make(parts.identity, {
      client: parts.client,
      ...given,
      harness,
      graph,
      commit: options.commit satisfies AiEventSink,
    } as AiAgentOptions);
    return builtAgent(agent, { revision: parts.revision, definition: { ...parts.definition } });
  }
}
