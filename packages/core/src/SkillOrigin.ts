/**
 * Where a skill comes from (the `origin` of `skills.list`), spelled once. `bundle:<name>` is a prefix (a bundle's `<name>:` ids), not a value here.
 * `user` is the only origin a person may write with `skills.put`; the folders of the other harnesses (`claude`, `dsh`, `agents`, `codex`, `antigravity`) are read-only.
 */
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

/** The origins of another harness's skill folders: read from disk, never written. */
export const EXTERNAL_SKILL_ORIGINS = [SkillOrigin.Dsh, SkillOrigin.Agents, SkillOrigin.Antigravity, SkillOrigin.Claude, SkillOrigin.Codex] as const;
export type ExternalSkillOrigin = (typeof EXTERNAL_SKILL_ORIGINS)[number];
