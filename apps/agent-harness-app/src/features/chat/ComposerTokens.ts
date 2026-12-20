import type { ComposerBoxHandle } from "../editor/Controller";
import { tokenInsertion } from "../editor/AttachmentTokens";
import { previewable } from "./AttachmentPreviewState";

export const imageNumbers = (before: number, staged: readonly { readonly type: string }[]): readonly number[] =>
  staged.flatMap((file, position) => (previewable(file) ? [before + position + 1] : []));

export function placeTokens(handle: ComposerBoxHandle | null, draft: string, numbers: readonly number[]): string | null {
  if (numbers.length === 0) return null;
  const editor = handle?.editor;
  if (editor === undefined) {
    const at = tokenInsertion(draft, draft.length, draft.length, numbers);
    return draft + at.insert;
  }
  const { from, to } = editor.getSelection();
  const at = tokenInsertion(editor.getValue(), from, to, numbers);
  editor.replaceRange(from, to, at.insert, at.caret);
  return null;
}
