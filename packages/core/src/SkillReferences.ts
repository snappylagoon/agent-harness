/**
 * What a skill refers to (docs/TOOL_GROUPS.md, "Skill references"): the words of a reference's status and source, spelled once.
 * The resolver (`plugin-skills`), the host and the app import them.
 */

/** What a reference resolves to in the live registry. */
export const SkillReferenceStatus = {
  /** One mounted tool (or a pattern with matches), and it is enabled. */
  Found: "found",
  /** Mounted, but switched off. */
  Disabled: "disabled",
  /** Nothing mounted answers to it. */
  Missing: "missing",
  /** The name fits more than one tool. */
  Ambiguous: "ambiguous",
} as const;
export type SkillReferenceStatus = (typeof SkillReferenceStatus)[keyof typeof SkillReferenceStatus];

/** How the reference was found. */
export const SkillReferenceSource = {
  /** Named in the skill's `allowed-tools`. */
  Declared: "declared",
  /** Found in the skill's body, as a whole word. */
  Detected: "detected",
  /** A file of the skill's own folder. */
  Own: "own",
} as const;
export type SkillReferenceSource = (typeof SkillReferenceSource)[keyof typeof SkillReferenceSource];
