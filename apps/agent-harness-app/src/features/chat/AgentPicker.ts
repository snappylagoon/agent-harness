import type { MethodResult } from "@agent-harness/client-sdk";
import { SkillOrigin } from "@agent-harness/core/SkillOrigin";
import type { ExternalSkillOrigin } from "@agent-harness/core/SkillOrigin";


export type AgentRow = MethodResult<"agents.list">["items"][number];

const EXTERNAL_LABELS: Readonly<Record<ExternalSkillOrigin, string>> = {
  [SkillOrigin.Claude]: "Claude Code",
  [SkillOrigin.Dsh]: "DeepSeek Harness",
  [SkillOrigin.Agents]: "Agents",
  [SkillOrigin.Codex]: "Codex",
  [SkillOrigin.Antigravity]: "Antigravity",
};

export function originLabel(origin: string): string {
  if (origin.startsWith("bundle:")) return `bundle ${origin.slice("bundle:".length)}`;
  return (EXTERNAL_LABELS as Readonly<Record<string, string>>)[origin] ?? origin;
}

export function missingText(missing: AgentRow["missing"]): string {
  const parts = [...(missing.skills.length > 0 ? [`skills ${missing.skills.join(", ")}`] : []), ...(missing.mcp.length > 0 ? [`MCP servers ${missing.mcp.join(", ")}`] : []), ...(missing.tools.length > 0 ? [`tools ${missing.tools.join(", ")}`] : [])];
  return parts.join("; ");
}

export const disabledReason = (agent: AgentRow): string | null => {
  const text = missingText(agent.missing);
  return text === "" ? null : `Missing on this machine: ${text}`;
};
