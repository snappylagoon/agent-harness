import type { ComposerBoxHandle } from "../editor/Controller";
import { AttachmentTokenKind, tokenInsertion } from "../editor/AttachmentTokens";
import type { AttachmentTokenSpec } from "../editor/AttachmentTokens";
import { previewable } from "./AttachmentPreviewState";
import { fileKey } from "./SendSteps";

export const attachmentTokenKindOf = (file: { readonly type: string }): AttachmentTokenKind =>
  previewable(file) ? AttachmentTokenKind.Image : AttachmentTokenKind.File;

export const attachmentTokensFor = (_before: number, staged: readonly File[]): readonly AttachmentTokenSpec[] =>
  staged.map((file) => ({
    id: fileKey(file),
    name: file.name,
    kind: attachmentTokenKindOf(file),
  }));

export const imageNumbers = (before: number, staged: readonly { readonly type: string }[]): readonly number[] =>
  staged.flatMap((file, position) => (previewable(file) ? [before + position + 1] : []));

export function placeTokens(handle: ComposerBoxHandle | null, draft: string, specs: readonly AttachmentTokenSpec[]): string | null {
  if (specs.length === 0) return null;
  const editor = handle?.editor;
  if (editor === undefined) {
    const at = tokenInsertion(draft, draft.length, draft.length, specs);
    return draft + at.insert;
  }
  const { from, to } = editor.getSelection();
  const at = tokenInsertion(editor.getValue(), from, to, specs);
  editor.replaceRange(from, to, at.insert, at.caret);
  return null;
}
