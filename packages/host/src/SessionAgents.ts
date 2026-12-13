/** The agent ref of a session made without one, when no session type or default is configured: the name `registryAgentSource` gives its agent. */
export const DEFAULT_AGENT_REF = "agent";

/**
 * Which agent spec a session runs by its type: a session type code maps to an agent ref (the `agentRef` of the session, which
 * the host's agent source reads). A type with no entry gets `default`, and with no `default`, `DEFAULT_AGENT_REF`.
 */
export type SessionAgents = {
  readonly default?: string;
  readonly types?: Readonly<Record<string, string>>;
};

/** The agent ref for a session of `sessionType` (`chat` when none is named). */
export function agentRefFor(map: SessionAgents | undefined, sessionType: string = "chat"): string {
  return map?.types?.[sessionType] ?? map?.default ?? DEFAULT_AGENT_REF;
}
