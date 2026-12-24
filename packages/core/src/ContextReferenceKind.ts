export const ContextReferenceKind = {
  Skill: "skill",
  Prompt: "prompt",
  File: "file",
  Folder: "folder",
  Attachment: "attachment",
  Image: "image",
  Issue: "issue",
} as const;
export type ContextReferenceKind = (typeof ContextReferenceKind)[keyof typeof ContextReferenceKind];

export const CONTEXT_REFERENCE_KINDS = [
  ContextReferenceKind.Skill,
  ContextReferenceKind.Prompt,
  ContextReferenceKind.File,
  ContextReferenceKind.Folder,
  ContextReferenceKind.Attachment,
  ContextReferenceKind.Image,
  ContextReferenceKind.Issue,
] as const;
