/** The kinds of a context reference a message carries next to its text (`turns.start` `references`), spelled once. */
export const ContextReferenceKind = {
  Skill: "skill",
  File: "file",
  Folder: "folder",
  Image: "image",
} as const;
export type ContextReferenceKind = (typeof ContextReferenceKind)[keyof typeof ContextReferenceKind];

/** Every kind, in the order a schema lists them. */
export const CONTEXT_REFERENCE_KINDS = [ContextReferenceKind.Skill, ContextReferenceKind.File, ContextReferenceKind.Folder, ContextReferenceKind.Image] as const;
