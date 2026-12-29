
import type { AiAgent } from "@agent-harness/agent";
import type { AiEventSink } from "@agent-harness/agent/Authoring";
import type { Session } from "./records/Session";
import type { SessionAgent } from "./records/SessionAgent";
import type { SessionConfig, SessionRuntime } from "./records/Settings";
import type { TrustedWake } from "./services/TrustedWake";
import type { TurnServices } from "./TurnServices";

export type BuiltAgent = {
  readonly kind: "built_agent";
  readonly agent: AiAgent;
  readonly revision: string | null;
  readonly definition: Readonly<Record<string, unknown>>;
  readonly extraTools?: readonly string[];
  readonly workspaceCwd?: string | null;
  /** Exact working directory used by the selected native harness; distinct from the workspace display path. */
  readonly harnessCwd?: string;
};

export function builtAgent(
  agent: AiAgent,
  options: { readonly revision?: string | null; readonly definition?: Readonly<Record<string, unknown>>; readonly extraTools?: readonly string[]; readonly workspaceCwd?: string | null; readonly harnessCwd?: string } = {},
): BuiltAgent {
  return {
    kind: "built_agent",
    agent,
    revision: options.revision ?? null,
    definition: options.definition ?? {},
    ...(options.workspaceCwd === undefined ? {} : { workspaceCwd: options.workspaceCwd }),
    ...(options.harnessCwd === undefined ? {} : { harnessCwd: options.harnessCwd }),
    ...(options.extraTools && options.extraTools.length > 0 ? { extraTools: options.extraTools } : {}),
  };
}

export function isBuiltAgent(value: AiAgent | BuiltAgent): value is BuiltAgent {
  return (value as { kind?: unknown }).kind === "built_agent";
}

export type AgentForOptions = {
  readonly personalityResolved?: boolean;
  readonly wake?: TrustedWake;
  readonly services?: TurnServices;
  readonly runtime: SessionRuntime | null;
  /** Timeline whose transcript a native harness session belongs to. */
  readonly timelineId?: string;
  /** The preceding turn's selected harness, used to detect a context handoff. */
  readonly previousHarness?: string | null;
  readonly previousHarnessCwd?: string | null;
  readonly previousNativeSessionId?: string | null;
  readonly hasPreviousTurn?: boolean;
  readonly commit: AiEventSink;
  readonly binding?: SessionAgent | null;
  /** A restart continuation: the CLI session of the cut-short turn and the harness that owns it. */
  readonly resume?: { readonly harness: string; readonly sessionId: string };
};

export interface IAgentSource {
  agentFor(session: Session, config: SessionConfig, options: AgentForOptions): Promise<AiAgent | BuiltAgent>;
}

export type AgentFactory = (
  session: Session,
  config: SessionConfig,
  commit: AiEventSink,
) => AiAgent | BuiltAgent | Promise<AiAgent | BuiltAgent>;

export class StaticAgentSource implements IAgentSource {
  private readonly factory: AgentFactory;

  constructor(factory: AgentFactory) {
    this.factory = factory;
  }

  async agentFor(session: Session, config: SessionConfig, options: AgentForOptions): Promise<AiAgent | BuiltAgent> {
    return await this.factory(session, config, options.commit);
  }
}
