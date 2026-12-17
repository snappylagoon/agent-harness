// A profile says how one CodeMirror editor behaves: a plain object (options, a keymap function and a list of extensions), so a new use of the editor is a new
// profile and no change of the core. `composerProfile` is the message box of the chat; `markdownProfile` is what a markdown file editor would use.
import { defaultKeymap } from "@codemirror/commands";
import type { Extension } from "@codemirror/state";
import type { KeyBinding } from "@codemirror/view";

import { LanguageId } from "../viewer/Registry";
import { historyKeys, submitKeys } from "./Extensions";
import type { Autosize, EditorCommands } from "./Extensions";
import { attachmentPills, referencePills } from "./Pills";

export const ProfileId = { Composer: "composer", Markdown: "markdown" } as const;
export type ProfileId = (typeof ProfileId)[keyof typeof ProfileId];

export type EditorProfile = {
  readonly id: ProfileId;
  /** The language of the text, loaded on demand by the viewer's language loader; `Plain` has none. */
  readonly language: LanguageId;
  readonly wrap: boolean;
  readonly lineNumbers: boolean;
  /** Shown while the document is empty; null for none. */
  readonly placeholder: string | null;
  readonly readOnly: boolean;
  readonly undoHistory: boolean;
  /** The box grows with its text between two heights; null: the host element sets the height. */
  readonly autosize: Autosize | null;
  /** The key bindings, in order (the first that handles a key wins), given the commands the host handles. */
  readonly keymap: (commands: EditorCommands) => readonly KeyBinding[];
  /** Further extensions: widgets, themes, anything else CodeMirror takes. */
  readonly extensions: readonly Extension[];
};

export type ProfileOptions = { readonly placeholder?: string | null; readonly readOnly?: boolean };

/** The message box of the chat: plain text, wrapping, Enter submits, Shift+Enter is a new line, grows from 4rem to 40% of the window, attachment and reference pills. No gutters. */
export function composerProfile({ placeholder = null, readOnly = false }: ProfileOptions = {}): EditorProfile {
  return {
    id: ProfileId.Composer,
    language: LanguageId.Plain,
    wrap: true,
    lineNumbers: false,
    placeholder,
    readOnly,
    undoHistory: true,
    autosize: { minHeight: "4rem", maxHeight: "40vh" },
    keymap: (commands) => [...submitKeys(commands), ...historyKeys(), ...defaultKeymap],
    extensions: [attachmentPills, referencePills],
  };
}

/** A markdown document: the markdown language, wrapping, the normal editing keys with undo history; line numbers are optional. The host sets the height. */
export function markdownProfile({ placeholder = null, readOnly = false, lineNumbers = false }: ProfileOptions & { readonly lineNumbers?: boolean } = {}): EditorProfile {
  return {
    id: ProfileId.Markdown,
    language: LanguageId.Markdown,
    wrap: true,
    lineNumbers,
    placeholder,
    readOnly,
    undoHistory: true,
    autosize: null,
    keymap: () => [...historyKeys(), ...defaultKeymap],
    extensions: [],
  };
}
