export const SkillOrigin = {
  User: "user",
  Internal: "internal",
  Shipped: "shipped",
  Claude: "claude",
  Dsh: "dsh",
  Agents: "agents",
  Codex: "codex",
  Antigravity: "antigravity",
} as const;
export type SkillOrigin = (typeof SkillOrigin)[keyof typeof SkillOrigin];

export const EXTERNAL_SKILL_ORIGINS = [SkillOrigin.Dsh, SkillOrigin.Agents, SkillOrigin.Antigravity, SkillOrigin.Claude, SkillOrigin.Codex] as const;
export type ExternalSkillOrigin = (typeof EXTERNAL_SKILL_ORIGINS)[number];
