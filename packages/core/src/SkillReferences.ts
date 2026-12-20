
export const SkillReferenceStatus = {
  Found: "found",
  Disabled: "disabled",
  Missing: "missing",
  Ambiguous: "ambiguous",
} as const;
export type SkillReferenceStatus = (typeof SkillReferenceStatus)[keyof typeof SkillReferenceStatus];

export const SkillReferenceSource = {
  Declared: "declared",
  Detected: "detected",
  Own: "own",
} as const;
export type SkillReferenceSource = (typeof SkillReferenceSource)[keyof typeof SkillReferenceSource];
