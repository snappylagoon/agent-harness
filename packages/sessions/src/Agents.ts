/**
 * `IAgentSource`: how a session turn gets the agent that runs it.
 *
 * The session layer does not know where an agent's definition comes from: a client's catalog, checked by the client, or the
 * `AgentSpec` the client gave with the turn (`SpecAgentSource`). So it asks a source: given the session and its resolved
 * settings, give back an `AiAgent` whose commit sink is the journal it is handed. `StaticAgentSource` is for a dev loop or a
 * test that builds the agent itself (the factory gets the session, its settings and the journal, and ignores the runtime).
 * `SessionAgentSource` (`Runtime.ts`) is the one that reads the runtime: it builds the harness and the graph from it.
 *
 *     const agent = await source.agentFor(session, config, { runtime, commit: journal });
 *
 * The agent is built per turn, because the journal is per turn, and a source that wants one expensive object (a client, a
 * tools runtime) shares it across the agents it builds.
 */

import type { AiAgent } from "@agent-harness/agent/Agent";
import type { AiEventSink } from "@agent-harness/agent/events/Emitter";
import type { Session } from "./records/Session";
import type { SessionAgent } from "./records/SessionAgent";
import type { SessionConfig, SessionRuntime } from "./records/Settings";
import type { TrustedWake } from "./services/TrustedWake";
import type { TurnServices } from "./TurnServices";

/**
 * An agent, and what the source knows of where it came from: the client's revision of it (opaque) and a snapshot of the
 * definition (the parts that can be edited after a turn ran: instructions, template revision ...), both kept on the turn.
 */
export type BuiltAgent = {
  readonly kind: "built_agent";
  readonly agent: AiAgent;
  readonly revision: string | null;
  readonly definition: Readonly<Record<string, unknown>>;
  /** Optional tools contributed by active plugin agent extensions (e.g. `issue_read`, `issue_write`). */
  readonly extraTools?: readonly string[];
};

/** A `BuiltAgent` (the Python `BuiltAgent(agent, revision=..., definition=...)`). */
export function builtAgent(
  agent: AiAgent,
  options: { readonly revision?: string | null; readonly definition?: Readonly<Record<string, unknown>>; readonly extraTools?: readonly string[] } = {},
): BuiltAgent {
  return {
    kind: "built_agent",
    agent,
    revision: options.revision ?? null,
    definition: options.definition ?? {},
    ...(options.extraTools && options.extraTools.length > 0 ? { extraTools: options.extraTools } : {}),
  };
}

/** Whether a source returned a `BuiltAgent` rather than a bare `AiAgent`. */
export function isBuiltAgent(value: AiAgent | BuiltAgent): value is BuiltAgent {
  return (value as { kind?: unknown }).kind === "built_agent";
}

export type AgentForOptions = {
  /** Set only for a turn a plugin reaction woke (`trustedWakeOf` of the request's metadata): the agent's own approvals default is then the binding's access, so the turn is not refused for it. A static source ignores it. */
  readonly wake?: TrustedWake;
  /** Short current-turn service callbacks, serialized with the journal; absent outside generation. */
  readonly services?: TurnServices;
  readonly runtime: SessionRuntime | null;
  readonly commit: AiEventSink;
  /** The session's active primary binding to an agent of the catalog (docs/AGENTS.md); null or absent: it runs as the host's one agent. */
  readonly binding?: SessionAgent | null;
};

export interface IAgentSource {
  /**
   * The agent for one turn of `session`, committing through `options.commit`. `config` is the session's effective settings
   * and `options.runtime` its type's (the session graph and the harness, none while the type has none): the source builds
   * the agent from its definition, and the turn passes `config.agent` as the request's settings.
   */
  agentFor(session: Session, config: SessionConfig, options: AgentForOptions): Promise<AiAgent | BuiltAgent>;
}

export type AgentFactory = (
  session: Session,
  config: SessionConfig,
  commit: AiEventSink,
) => AiAgent | BuiltAgent | Promise<AiAgent | BuiltAgent>;

/** An `IAgentSource` from a function, sync or async: `new StaticAgentSource((session, config, commit) => make(commit))`. */
export class StaticAgentSource implements IAgentSource {
  private readonly factory: AgentFactory;

  constructor(factory: AgentFactory) {
    this.factory = factory;
  }

  async agentFor(session: Session, config: SessionConfig, options: AgentForOptions): Promise<AiAgent | BuiltAgent> {
    return await this.factory(session, config, options.commit);
  }
}
