import { AGENT_ACCESS_ORDER } from "./Definition";
import type { AgentAccess, AgentDefinition, AgentLimits } from "./Definition";

/** What the session type and the host allow: the ceiling an agent may only lower. A `limits` key left out is unbounded; `approvals` left out is the strictest (read). */
export type AgentCeiling = {
  readonly tools?: { readonly enabled?: readonly string[]; readonly access?: AgentAccess };
  readonly limits?: AgentLimits;
  readonly approvals?: { readonly autoApprove?: AgentAccess };
};

const LIMIT_KEYS = ["maxSteps", "maxTotalTokens", "maxSeconds", "maxCostUsd", "maxOperationTokens"] as const;
const rank = (access: AgentAccess): number => AGENT_ACCESS_ORDER.indexOf(access);

/** The keys of `definition` that are wider than `ceiling` (empty: it only narrows), spelled as the file spells them. */
export function agentWidenings(ceiling: AgentCeiling, definition: AgentDefinition): string[] {
  const keys: string[] = [];
  for (const name of LIMIT_KEYS) {
    const asked = definition.limits?.[name];
    const held = ceiling.limits?.[name];
    if (asked !== undefined && held !== undefined && asked > held) {
      keys.push(`limits.${name}`);
    }
  }
  const approve = definition.approvals?.autoApprove;
  if (approve !== undefined && rank(approve) > rank(ceiling.approvals?.autoApprove ?? AGENT_ACCESS_ORDER[0]!)) {
    keys.push("approvals.autoApprove");
  }
  const access = definition.tools?.access;
  if (access !== undefined && ceiling.tools?.access !== undefined && rank(access) > rank(ceiling.tools.access)) {
    keys.push("tools.access");
  }
  const held = ceiling.tools?.enabled;
  if (held !== undefined && (definition.tools?.enabled ?? []).some((name) => !held.includes(name))) {
    keys.push("tools.enabled");
  }
  return keys;
}
