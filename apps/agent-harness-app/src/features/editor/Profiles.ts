import { defaultKeymap } from "@codemirror/commands";
import type { Extension } from "@codemirror/state";
import type { KeyBinding } from "@codemirror/view";

import { LanguageId } from "../viewer/Registry";
import { historyKeys, submitKeys } from "./Extensions";
import type { Autosize, EditorCommands } from "./Extensions";
import { attachmentPills, referencePills } from "./Pills";

export const ProfileId = { Composer: "composer", Markdown: "markdown", Yaml: "yaml" } as const;
export type ProfileId = (typeof ProfileId)[keyof typeof ProfileId];

export type EditorProfile = {
  readonly id: ProfileId;
  readonly language: LanguageId;
  readonly wrap: boolean;
  readonly lineNumbers: boolean;
  readonly placeholder: string | null;
  readonly readOnly: boolean;
  readonly undoHistory: boolean;
  readonly autosize: Autosize | null;
  readonly keymap: (commands: EditorCommands) => readonly KeyBinding[];
  readonly extensions: readonly Extension[];
};

export type ProfileOptions = { readonly placeholder?: string | null; readonly readOnly?: boolean };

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

/** A page-sized YAML box: line numbers, undo, no wrapping (a long value scrolls, so the lines keep their indentation), and a height left to the host. */
export function yamlProfile({ readOnly = false }: Pick<ProfileOptions, "readOnly"> = {}): EditorProfile {
  return {
    id: ProfileId.Yaml,
    language: LanguageId.Yaml,
    wrap: false,
    lineNumbers: true,
    placeholder: null,
    readOnly,
    undoHistory: true,
    autosize: null,
    keymap: () => [...historyKeys(), ...defaultKeymap],
    extensions: [],
  };
}
