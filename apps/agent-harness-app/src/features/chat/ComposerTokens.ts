// How the composer puts attachment tokens (`[Image #N]`, see editor/AttachmentTokens) into the message when the CodeMirror box is on. Pure.
import type { ComposerBoxHandle } from "../editor/Controller";
import { tokenInsertion } from "../editor/AttachmentTokens";
import { previewable } from "./AttachmentPreviewState";

/** The numbers the staged files get when `before` attachments are already in the row: only the images have a token (the others stay chips). */
export const imageNumbers = (before: number, staged: readonly { readonly type: string }[]): readonly number[] =>
  staged.flatMap((file, position) => (previewable(file) ? [before + position + 1] : []));

/**
 * Put the tokens of `numbers` at the caret of the box (a space around them as needed). An editor takes the edit itself, so its undo covers it, and the
 * answer is null. A box that cannot (the editor is still loading) gets them at the end of `draft`: the answer is the new text.
 */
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
