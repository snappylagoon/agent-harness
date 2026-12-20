
import { ToolGroupErrorCode } from "../../../../../packages/core/src/ToolGroups";

export const EditorPhase = { Idle: "idle", Editing: "editing", Saving: "saving", Failed: "failed" } as const;
export type EditorPhase = (typeof EditorPhase)[keyof typeof EditorPhase];

export const EditorEventKind = {
  Open: "open",
  Change: "change",
  Save: "save",
  Saved: "saved",
  Rejected: "rejected",
  Cancel: "cancel",
  Outdated: "outdated",
} as const;
export type EditorEventKind = (typeof EditorEventKind)[keyof typeof EditorEventKind];

export type GroupDraft = { readonly id: string | null; readonly name: string; readonly description: string; readonly members: readonly string[] };

export type EditorError = { readonly code: string; readonly message: string };

export type EditorState =
  | { readonly phase: typeof EditorPhase.Idle }
  | { readonly phase: typeof EditorPhase.Editing; readonly draft: GroupDraft; readonly outdated: boolean }
  | { readonly phase: typeof EditorPhase.Saving; readonly draft: GroupDraft }
  | { readonly phase: typeof EditorPhase.Failed; readonly draft: GroupDraft; readonly error: EditorError };

export type EditorEvent =
  | { readonly kind: typeof EditorEventKind.Open; readonly group: GroupDraft | null }
  | { readonly kind: typeof EditorEventKind.Change; readonly patch: Partial<GroupDraft> }
  | { readonly kind: typeof EditorEventKind.Save }
  | { readonly kind: typeof EditorEventKind.Saved }
  | { readonly kind: typeof EditorEventKind.Rejected; readonly error: EditorError }
  | { readonly kind: typeof EditorEventKind.Cancel }
  | { readonly kind: typeof EditorEventKind.Outdated };

export const IDLE_EDITOR: EditorState = { phase: EditorPhase.Idle };

export const emptyDraft = (): GroupDraft => ({ id: null, name: "", description: "", members: [] });

const hasName = (draft: GroupDraft): boolean => draft.name.trim() !== "";

export function reduceEditor(state: EditorState, event: EditorEvent): EditorState {
  switch (event.kind) {
    case EditorEventKind.Open:
      return { phase: EditorPhase.Editing, draft: event.group ?? emptyDraft(), outdated: false };
    case EditorEventKind.Change:
      if (state.phase === EditorPhase.Editing) {
        return { ...state, draft: { ...state.draft, ...event.patch } };
      }
      return state.phase === EditorPhase.Failed ? { phase: EditorPhase.Editing, draft: { ...state.draft, ...event.patch }, outdated: false } : state;
    case EditorEventKind.Save:
      return (state.phase === EditorPhase.Editing || state.phase === EditorPhase.Failed) && hasName(state.draft) ? { phase: EditorPhase.Saving, draft: state.draft } : state;
    case EditorEventKind.Saved:
      return state.phase === EditorPhase.Saving ? IDLE_EDITOR : state;
    case EditorEventKind.Rejected:
      return state.phase === EditorPhase.Saving ? { phase: EditorPhase.Failed, draft: state.draft, error: event.error } : state;
    case EditorEventKind.Cancel:
      return IDLE_EDITOR;
    case EditorEventKind.Outdated:
      return state.phase === EditorPhase.Editing ? { ...state, outdated: true } : state;
  }
}

export const isOpen = (state: EditorState): boolean => state.phase !== EditorPhase.Idle;

export const canSave = (state: EditorState): boolean => (state.phase === EditorPhase.Editing || state.phase === EditorPhase.Failed) && hasName(state.draft);

export const isOutdated = (state: EditorState): boolean => state.phase === EditorPhase.Editing && state.outdated;

export const nameError = (state: EditorState): string | null => (state.phase === EditorPhase.Failed && state.error.code === ToolGroupErrorCode.NameTaken ? state.error.message : null);

export const isDerivedRefusal = (state: EditorState): boolean => state.phase === EditorPhase.Failed && state.error.code === ToolGroupErrorCode.Derived;

const escapeRegex = (char: string): string => char.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function patternToRegex(pattern: string): RegExp {
  let out = "";
  let i = 0;
  while (i < pattern.length) {
    const char = pattern.charAt(i++);
    if (char === "*") {
      out += ".*";
    } else if (char === "?") {
      out += ".";
    } else if (char === "[") {
      let j = i;
      if (pattern.charAt(j) === "!") j++;
      if (pattern.charAt(j) === "]") j++;
      while (j < pattern.length && pattern.charAt(j) !== "]") j++;
      if (j >= pattern.length) {
        out += "\\[";
      } else {
        let body = pattern.slice(i, j).replaceAll("\\", "\\\\");
        i = j + 1;
        if (body.startsWith("!")) body = `^${body.slice(1)}`;
        else if (body.startsWith("^")) body = `\\${body}`;
        out += `[${body.replaceAll("]", "\\]")}]`;
      }
    } else {
      out += escapeRegex(char);
    }
  }
  return new RegExp(`^(?:${out})$`, "s");
}

export function matchMembers(pattern: string, toolNames: readonly string[]): string[] {
  const regex = patternToRegex(pattern);
  return toolNames.filter((name) => regex.test(name));
}

export type MemberPreview = { readonly member: string; readonly matched: readonly string[]; readonly matchesNone: boolean };

export function draftMatches(members: readonly string[], toolNames: readonly string[]): MemberPreview[] {
  return members.map((member) => {
    const matched = matchMembers(member, toolNames);
    return { member, matched, matchesNone: matched.length === 0 };
  });
}
