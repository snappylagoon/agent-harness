export const ProjectContextKind = {
  ContextFile: "context_file",
  Skill: "skill",
} as const;
export type ProjectContextKind = (typeof ProjectContextKind)[keyof typeof ProjectContextKind];
