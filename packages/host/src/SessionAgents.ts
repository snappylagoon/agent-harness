export const DEFAULT_AGENT_REF = "agent";

export type SessionAgents = {
  readonly default?: string;
  readonly types?: Readonly<Record<string, string>>;
};

export function agentRefFor(map: SessionAgents | undefined, sessionType: string = "chat"): string {
  return map?.types?.[sessionType] ?? map?.default ?? DEFAULT_AGENT_REF;
}
