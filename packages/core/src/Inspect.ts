/**
 * What `skills.get`, `tools.get` and `agents.get` answer when the name is not mounted. The host and the protocol share these words, so they are spelled once here; each is a
 * row of the protocol's error table (`packages/protocol/src/wire/Errors.ts`).
 */
export const InspectErrorCode = {
  /** No skill of that name is mounted. */
  SkillNotFound: "skill_not_found",
  /** No agent of that catalogue id exists. */
  AgentNotFound: "agent_not_found",
  /** No tool of that registry id is mounted. */
  ToolNotFound: "tool_not_found",
} as const;
export type InspectErrorCode = (typeof InspectErrorCode)[keyof typeof InspectErrorCode];
