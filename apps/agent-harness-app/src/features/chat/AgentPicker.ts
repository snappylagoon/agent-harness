import type { MethodResult } from "@agent-harness/client-sdk";

// The agent picker's rows, pure: what each catalogue agent shows and whether it can be chosen (docs/AGENTS.md, "In the app"). An agent that names a
// skill, an MCP server or a tool this machine does not have is shown, disabled, with the reason, because binding it would be refused (`agent_unresolved`).

export type AgentRow = MethodResult<"agents.list">["items"][number];

/** The origin as a badge: `bundle:acme` is "acme" (a bundle), the others are their own word. */
export function originLabel(origin: string): string {
  return origin.startsWith("bundle:") ? `bundle ${origin.slice("bundle:".length)}` : origin;
}

/** What the machine lacks for this agent, as one sentence part ("skills a, b; MCP servers c"), or "" when it lacks nothing. */
export function missingText(missing: AgentRow["missing"]): string {
  const parts = [...(missing.skills.length > 0 ? [`skills ${missing.skills.join(", ")}`] : []), ...(missing.mcp.length > 0 ? [`MCP servers ${missing.mcp.join(", ")}`] : []), ...(missing.tools.length > 0 ? [`tools ${missing.tools.join(", ")}`] : [])];
  return parts.join("; ");
}

/** Why a row cannot be chosen: null when it can. */
export const disabledReason = (agent: AgentRow): string | null => {
  const text = missingText(agent.missing);
  return text === "" ? null : `Missing on this machine: ${text}`;
};
