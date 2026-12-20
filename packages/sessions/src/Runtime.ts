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


export const INTERNAL = INTERNAL_HARNESS_NAME;
const OURS = ["graph", "harness", "commit"] as const;

export function layered(own: string | null | undefined, text: string | null | undefined): string | null {
  const joined = [own, text].filter((part): part is string => part !== null && part !== undefined && part !== "").join("\n\n");
  return joined === "" ? null : joined;
}

export type AgentParts = {
  readonly identity: AiAgentIdentity | string;
  readonly client: unknown;
  readonly agent: Readonly<Record<string, unknown>>;
  readonly harness: string | null;
  readonly harnessOptions: Readonly<Record<string, unknown>>;
  readonly revision: string | null;
  readonly definition: Readonly<Record<string, unknown>>;
};

export function agentParts(
  init: Pick<AgentParts, "identity" | "client"> & Partial<Omit<AgentParts, "identity" | "client">>,
): AgentParts {
  return { agent: {}, harness: null, harnessOptions: {}, revision: null, definition: {}, ...init };
}

export type AgentDefinition = (session: Session | null, config: SessionConfig) => AgentParts | Promise<AgentParts>;

export type MakeAgent = (identity: AiAgentIdentity | string, options: AiAgentOptions) => AiAgent;

const makeAiAgent: MakeAgent = (identity, options) => new AiAgent(identity, options);

function configOf(own: unknown): AiAgentConfig {
  return AiAgentConfigSchema.parse(own ?? {});
}

export function withTypeLimits(own: unknown, config: SessionConfig): AiAgentConfig {
  const base = configOf(own);
  return config.agent?.budget === undefined
    ? base
    : aiAgentConfigOverriddenBy(base, AiAgentConfigSchema.parse({ budget: config.agent.budget }));
}

const union = (a: readonly string[] | undefined, b: readonly string[] | undefined): string[] | undefined => (a === undefined && b === undefined ? undefined : [...new Set([...(a ?? []), ...(b ?? [])])]);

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
    if (config.agent?.wait !== undefined) {
      given["settings"] = aiAgentConfigOverriddenBy(
        configOf(given["settings"]),
        AiAgentConfigSchema.parse({ wait: config.agent.wait }),
      );
    }
    if (options.wake !== undefined) {
      given["settings"] = aiAgentConfigOverriddenBy(
        configOf(given["settings"]),
        AiAgentConfigSchema.parse({ approvals: { autoApprove: options.wake.access } }),
      );
    }
    given["settings"] = withLayerPermissions(withTypeLimits(given["settings"], config), config);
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
