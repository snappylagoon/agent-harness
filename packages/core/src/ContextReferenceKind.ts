export const ContextReferenceKind = {
  Skill: "skill",
  File: "file",
  Folder: "folder",
  Image: "image",
} as const;
export type ContextReferenceKind = (typeof ContextReferenceKind)[keyof typeof ContextReferenceKind];

export const CONTEXT_REFERENCE_KINDS = [ContextReferenceKind.Skill, ContextReferenceKind.File, ContextReferenceKind.Folder, ContextReferenceKind.Image] as const;
