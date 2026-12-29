export const ProjectContextKind = {
  ContextFile: "context_file",
  Skill: "skill",
} as const;
export type ProjectContextKind = (typeof ProjectContextKind)[keyof typeof ProjectContextKind];

/** Session metadata records the landing draft's instruction-file exclusions by scan label. */
export const PROJECT_CONTEXT_EXCLUDED_FILES = "project_context_excluded_files";

export function projectContextLabels(excludedFiles: readonly string[]): Readonly<Record<string, string>> {
  return excludedFiles.length === 0 ? {} : { [PROJECT_CONTEXT_EXCLUDED_FILES]: JSON.stringify([...new Set(excludedFiles)]) };
}

export function excludedProjectContextFiles(labels: Readonly<Record<string, string>>): readonly string[] {
  try {
    const value: unknown = JSON.parse(labels[PROJECT_CONTEXT_EXCLUDED_FILES] ?? "[]");
    return Array.isArray(value) && value.every((item) => typeof item === "string") ? value : [];
  } catch {
    return [];
  }
}
