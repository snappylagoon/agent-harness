import { act } from "react";

// The app owns its CodeMirror install, so the tests reach it by path rather than by package name.
import { EditorView } from "../../apps/agent-harness-app/node_modules/@codemirror/view";

export const editorViewOf = (inside: HTMLElement): EditorView => EditorView.findFromDOM(inside.closest<HTMLElement>(".cm-editor")!)!;

/** The text of the CodeMirror editor that holds `inside`, replaced as a person's edit would. */
export function replaceEditorText(inside: HTMLElement, text: string): void {
  const view = editorViewOf(inside);
  act(() => {
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text }, userEvent: "input" });
  });
}
