export const InspectErrorCode = {
  SkillNotFound: "skill_not_found",
  AgentNotFound: "agent_not_found",
  ToolNotFound: "tool_not_found",
} as const;
export type InspectErrorCode = (typeof InspectErrorCode)[keyof typeof InspectErrorCode];
