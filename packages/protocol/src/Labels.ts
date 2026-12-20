export const LabelTargetKind = {
  Prompt: "prompt",
  Skill: "skill",
  Tool: "tool",
  Agent: "agent",
  Plugin: "plugin",
  Issue: "issue",
} as const;
export type LabelTargetKind = (typeof LabelTargetKind)[keyof typeof LabelTargetKind];

export const LABEL_TARGET_KINDS = Object.values(LabelTargetKind);
