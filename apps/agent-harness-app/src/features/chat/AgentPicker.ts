import type { MethodResult } from "@agent-harness/client-sdk";
import { SkillOrigin } from "@agent-harness/core/SkillOrigin";
import type { ExternalSkillOrigin } from "@agent-harness/core/SkillOrigin";

// The agent picker's rows, pure: what each catalogue agent shows and whether it can be chosen (docs/AGENTS.md, "In the app"). An agent that names a
// skill, an MCP server or a tool this machine does not have is shown, disabled, with the reason, because binding it would be refused (`agent_unresolved`).

export type AgentRow = MethodResult<"agents.list">["items"][number];

/** The names of the other harnesses whose skill folders are read: the badge says which one a skill came from. */
const EXTERNAL_LABELS: Readonly<Record<ExternalSkillOrigin, string>> = {
  [SkillOrigin.Claude]: "Claude Code",
  [SkillOrigin.Dsh]: "DeepSeek Harness",
  [SkillOrigin.Agents]: "Agents",
  [SkillOrigin.Codex]: "Codex",
  [SkillOrigin.Antigravity]: "Antigravity",
};

/** The origin as a badge: `bundle:acme` is "bundle acme", a folder of another harness is that harness's name, the others are their own word. */
export function originLabel(origin: string): string {
  if (origin.startsWith("bundle:")) return `bundle ${origin.slice("bundle:".length)}`;
  return (EXTERNAL_LABELS as Readonly<Record<string, string>>)[origin] ?? origin;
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
