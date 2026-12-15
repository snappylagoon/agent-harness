// The lifecycle of the tool group editor as one pure reducer (docs/TOOL_GROUPS.md). A group is a name, a description and members
// (tool names and shell patterns over them); the editor holds a draft until the host accepts it.
//
//   Idle     --Open-->      Editing
//   Editing  --Change-->    Editing        --Outdated--> Editing (outdated)   --Cancel--> Idle   --Save (name set)--> Saving
//   Saving   --Saved-->     Idle           --Rejected--> Failed               --Cancel--> Idle
//   Failed   --Change-->    Editing        --Save--> Saving                   --Cancel--> Idle
// Every other (state, event) pair leaves the state as it is: a Saved or a Rejected that arrives when nothing is being saved is stale.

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

/** What is being edited: `id` is null for a new group (the host makes the id from the name). */
export type GroupDraft = { readonly id: string | null; readonly name: string; readonly description: string; readonly members: readonly string[] };

/** Why the host refused: a code of `ToolGroupErrorCode` (a derived id, a name taken) or another one, and the words to show. */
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

/** Whether the draft has a name the host can make an id from. */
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

/** The editor is showing (a draft is held in any phase but Idle). */
export const isOpen = (state: EditorState): boolean => state.phase !== EditorPhase.Idle;

/** Save is offered when a draft has a name and no save is under way. */
export const canSave = (state: EditorState): boolean => (state.phase === EditorPhase.Editing || state.phase === EditorPhase.Failed) && hasName(state.draft);

/** The tool list changed while the draft was open: the preview may differ from what the draft was written against. */
export const isOutdated = (state: EditorState): boolean => state.phase === EditorPhase.Editing && state.outdated;

/** A refusal about the name (a clash), to show beside the name field. */
export const nameError = (state: EditorState): string | null => (state.phase === EditorPhase.Failed && state.error.code === ToolGroupErrorCode.NameTaken ? state.error.message : null);

/** A refusal because the group is a derived one (it cannot be replaced). */
export const isDerivedRefusal = (state: EditorState): boolean => state.phase === EditorPhase.Failed && state.error.code === ToolGroupErrorCode.Derived;

// The same reading of a pattern as the host's `fnmatchCase` (`packages/agent/src/tools/Fnmatch.ts`, Python's fnmatchcase): the app does not import
// the agent package, and tests/app/ToolGroups.test.ts holds the cases.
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

/** The tool names a member (a name or a shell pattern) matches, in the order given. */
export function matchMembers(pattern: string, toolNames: readonly string[]): string[] {
  const regex = patternToRegex(pattern);
  return toolNames.filter((name) => regex.test(name));
}

export type MemberPreview = { readonly member: string; readonly matched: readonly string[]; readonly matchesNone: boolean };

/** Per member of the draft, the tools it matches now; a member that matches none is flagged. */
export function draftMatches(members: readonly string[], toolNames: readonly string[]): MemberPreview[] {
  return members.map((member) => {
    const matched = matchMembers(member, toolNames);
    return { member, matched, matchesNone: matched.length === 0 };
  });
}
