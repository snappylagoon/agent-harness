// The lifecycle of the computer access profile editor as one pure reducer (docs/COMPUTER_PROFILES.md). A profile is a name, a description,
// a mode and window patterns (one per line in the draft); the editor holds a draft until the host accepts it. A profile is the host's to
// apply: nothing here is sent to the model.
//
//   Closed    --OpenNew-->  New          --OpenEdit-->  Editing (target: id and revision the draft was opened on)
//   New | Editing | Outdated --Change--> same   --Save (draft valid)--> Saving   --Cancel--> Closed
//   Editing   --Outdated--> Outdated (the profile changed or vanished while the draft was open; the draft is kept)
//   Saving    --Saved--> Closed     --Rejected--> Failed (the host's words over the draft)     
//   Failed    --Change--> New | Editing   --Save--> Saving   --Cancel--> Closed
// Every other (state, event) pair leaves the state as it is: a Saved or a Rejected that arrives when nothing is being saved is stale,
// and opening another draft over a save in flight is ignored.

import {
  COMPUTER_PROFILE_LIMITS, ComputerProfilePatternProblem, ComputerRestrictionRule, computerRestrictionVerdict, parseComputerProfilePatterns,
} from "@agent-harness/protocol/ComputerAutomation";

import { ComputerAccessProfileMode, ComputerProfileErrorCode } from "../../../../../packages/core/src/ComputerProfiles";

export const ComputerProfileEditorKind = { Closed: "closed", New: "new", Editing: "editing", Outdated: "outdated", Saving: "saving", Failed: "failed" } as const;
export type ComputerProfileEditorKind = (typeof ComputerProfileEditorKind)[keyof typeof ComputerProfileEditorKind];

export const ComputerProfileEventKind = {
  OpenNew: "open_new",
  OpenEdit: "open_edit",
  Change: "change",
  Save: "save",
  Saved: "saved",
  Rejected: "rejected",
  Cancel: "cancel",
  Outdated: "outdated",
} as const;
export type ComputerProfileEventKind = (typeof ComputerProfileEventKind)[keyof typeof ComputerProfileEventKind];

/** Why an open draft is out of date: its profile was written by someone else, or it is gone. */
export const OutdatedReason = { Changed: "changed", Removed: "removed" } as const;
export type OutdatedReason = (typeof OutdatedReason)[keyof typeof OutdatedReason];

/** What the form holds: `patterns` is the text of the box, one window pattern per line. */
export type ProfileDraft = {
  readonly name: string;
  readonly description: string;
  readonly mode: ComputerAccessProfileMode;
  readonly patterns: string;
};

/** The profile a draft was opened on: its id and the revision it had then. */
export type ProfileTarget = { readonly id: string; readonly revision: string };

/** A profile as the editor opens it (the wire's view, in camelCase). */
export type ProfileSource = ProfileTarget & { readonly name: string; readonly description: string; readonly mode: ComputerAccessProfileMode; readonly patterns: readonly string[] };

/** Why the host refused: a code of `ComputerProfileErrorCode` or another one, and the words to show. */
export type ProfileError = { readonly code: string; readonly message: string };

export type ComputerProfileEditorState =
  | { readonly kind: typeof ComputerProfileEditorKind.Closed }
  | { readonly kind: typeof ComputerProfileEditorKind.New; readonly draft: ProfileDraft }
  | { readonly kind: typeof ComputerProfileEditorKind.Editing; readonly target: ProfileTarget; readonly draft: ProfileDraft }
  | { readonly kind: typeof ComputerProfileEditorKind.Outdated; readonly target: ProfileTarget; readonly draft: ProfileDraft; readonly reason: OutdatedReason }
  | { readonly kind: typeof ComputerProfileEditorKind.Saving; readonly target: ProfileTarget | null; readonly draft: ProfileDraft }
  | { readonly kind: typeof ComputerProfileEditorKind.Failed; readonly target: ProfileTarget | null; readonly draft: ProfileDraft; readonly error: ProfileError };

export type ComputerProfileEvent =
  | { readonly kind: typeof ComputerProfileEventKind.OpenNew }
  | { readonly kind: typeof ComputerProfileEventKind.OpenEdit; readonly profile: ProfileSource }
  | { readonly kind: typeof ComputerProfileEventKind.Change; readonly patch: Partial<ProfileDraft> }
  | { readonly kind: typeof ComputerProfileEventKind.Save }
  | { readonly kind: typeof ComputerProfileEventKind.Saved }
  | { readonly kind: typeof ComputerProfileEventKind.Rejected; readonly error: ProfileError }
  | { readonly kind: typeof ComputerProfileEventKind.Cancel }
  | { readonly kind: typeof ComputerProfileEventKind.Outdated; readonly reason: OutdatedReason };

export const CLOSED_COMPUTER_PROFILE_EDITOR: ComputerProfileEditorState = { kind: ComputerProfileEditorKind.Closed };

export const emptyProfileDraft = (): ProfileDraft => ({ name: "", description: "", mode: ComputerAccessProfileMode.DenyList, patterns: "" });

/** The draft of a profile: the patterns one per line. */
export const draftOf = (profile: ProfileSource): ProfileDraft => ({ name: profile.name, description: profile.description, mode: profile.mode, patterns: profile.patterns.join("\n") });

/** The entries of the pattern box: one per line, trimmed, blank lines dropped. */
export const patternLines = (text: string): string[] => text.split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== "");

export type DraftErrors = { readonly name: string | null; readonly description: string | null; readonly patterns: string | null };

const NO_ERRORS: DraftErrors = { name: null, description: null, patterns: null };

const patternProblemText = (problem: ComputerProfilePatternProblem, pattern: string): string => {
  switch (problem) {
    case ComputerProfilePatternProblem.Empty:
      return "A pattern is empty";
    case ComputerProfilePatternProblem.TooLong:
      return `"${pattern}" is longer than ${COMPUTER_PROFILE_LIMITS.patternChars} characters`;
    case ComputerProfilePatternProblem.Malformed:
      return `"${pattern}" is not a pattern: write process:name.exe or title:text (a * in a title matches any run)`;
    case ComputerProfilePatternProblem.TooMany:
      return `At most ${COMPUTER_PROFILE_LIMITS.patterns} patterns`;
  }
};

/** The inline refusals of a draft (null where the field is fine); the host checks again on save. */
export function draftErrors(draft: ProfileDraft): DraftErrors {
  const name = draft.name.trim();
  let nameText: string | null = null;
  if (name === "" || !/[\p{L}\p{N}]/u.test(name)) {
    nameText = "Give the profile a name with a letter or a digit";
  } else if (name.length > COMPUTER_PROFILE_LIMITS.nameChars) {
    nameText = `At most ${COMPUTER_PROFILE_LIMITS.nameChars} characters`;
  }
  const descriptionText = draft.description.length > COMPUTER_PROFILE_LIMITS.descriptionChars ? `At most ${COMPUTER_PROFILE_LIMITS.descriptionChars} characters` : null;
  const parsed = parseComputerProfilePatterns(patternLines(draft.patterns));
  const patternsText = parsed.ok ? null : patternProblemText(parsed.problem, parsed.pattern);
  return nameText === null && descriptionText === null && patternsText === null ? NO_ERRORS : { name: nameText, description: descriptionText, patterns: patternsText };
}

const isValid = (draft: ProfileDraft): boolean => {
  const errors = draftErrors(draft);
  return errors.name === null && errors.description === null && errors.patterns === null;
};

/** An allow list with no pattern lets no window through: saved as it is, it blocks the computer tools entirely. */
export const emptyAllowListWarning = (draft: ProfileDraft): boolean => draft.mode === ComputerAccessProfileMode.AllowList && patternLines(draft.patterns).length === 0;

const targetOf = (state: ComputerProfileEditorState): ProfileTarget | null => ("target" in state ? state.target : null);

/** The state a draft goes back to after a change: a new draft, or an edit of the profile it was opened on. */
const editable = (target: ProfileTarget | null, draft: ProfileDraft): ComputerProfileEditorState =>
  target === null ? { kind: ComputerProfileEditorKind.New, draft } : { kind: ComputerProfileEditorKind.Editing, target, draft };

export function reduceComputerProfileEditor(state: ComputerProfileEditorState, event: ComputerProfileEvent): ComputerProfileEditorState {
  switch (event.kind) {
    case ComputerProfileEventKind.OpenNew:
      return state.kind === ComputerProfileEditorKind.Saving ? state : { kind: ComputerProfileEditorKind.New, draft: emptyProfileDraft() };
    case ComputerProfileEventKind.OpenEdit:
      return state.kind === ComputerProfileEditorKind.Saving
        ? state
        : { kind: ComputerProfileEditorKind.Editing, target: { id: event.profile.id, revision: event.profile.revision }, draft: draftOf(event.profile) };
    case ComputerProfileEventKind.Change:
      switch (state.kind) {
        case ComputerProfileEditorKind.New:
        case ComputerProfileEditorKind.Editing:
        case ComputerProfileEditorKind.Outdated:
          return { ...state, draft: { ...state.draft, ...event.patch } };
        case ComputerProfileEditorKind.Failed:
          return editable(state.target, { ...state.draft, ...event.patch });
        case ComputerProfileEditorKind.Closed:
        case ComputerProfileEditorKind.Saving:
          return state;
      }
      return state;
    case ComputerProfileEventKind.Save:
      return canSave(state) && "draft" in state ? { kind: ComputerProfileEditorKind.Saving, target: targetOf(state), draft: state.draft } : state;
    case ComputerProfileEventKind.Saved:
      return state.kind === ComputerProfileEditorKind.Saving ? CLOSED_COMPUTER_PROFILE_EDITOR : state;
    case ComputerProfileEventKind.Rejected:
      return state.kind === ComputerProfileEditorKind.Saving ? { kind: ComputerProfileEditorKind.Failed, target: state.target, draft: state.draft, error: event.error } : state;
    case ComputerProfileEventKind.Cancel:
      return CLOSED_COMPUTER_PROFILE_EDITOR;
    case ComputerProfileEventKind.Outdated:
      return state.kind === ComputerProfileEditorKind.Editing ? { kind: ComputerProfileEditorKind.Outdated, target: state.target, draft: state.draft, reason: event.reason } : state;
  }
}

/** The editor is showing (a draft is held in any state but Closed). */
export const isOpen = (state: ComputerProfileEditorState): boolean => state.kind !== ComputerProfileEditorKind.Closed;

/** Save is offered when the draft is valid and no save is under way. */
export const canSave = (state: ComputerProfileEditorState): boolean => {
  switch (state.kind) {
    case ComputerProfileEditorKind.New:
    case ComputerProfileEditorKind.Editing:
    case ComputerProfileEditorKind.Outdated:
    case ComputerProfileEditorKind.Failed:
      return isValid(state.draft);
    case ComputerProfileEditorKind.Closed:
    case ComputerProfileEditorKind.Saving:
      return false;
  }
};

/** A refusal about the name (a clash), to show beside the name field. */
export const nameClash = (state: ComputerProfileEditorState): string | null =>
  state.kind === ComputerProfileEditorKind.Failed && state.error.code === ComputerProfileErrorCode.NameTaken ? state.error.message : null;

/** A refusal about a pattern the host found malformed (the inline check should have caught it), to show beside the pattern box. */
export const patternRefusal = (state: ComputerProfileEditorState): string | null =>
  state.kind === ComputerProfileEditorKind.Failed && state.error.code === ComputerProfileErrorCode.InvalidPattern ? state.error.message : null;

/** The words over the draft when the edited profile changed or vanished, or null. */
export const outdatedNotice = (state: ComputerProfileEditorState): string | null => {
  if (state.kind !== ComputerProfileEditorKind.Outdated) return null;
  return state.reason === OutdatedReason.Removed ? "This profile was removed. Saving creates it again." : "This profile changed since you opened it. Saving replaces the change.";
};

export const PreviewVerdict = { Allowed: "allowed", Refused: "refused", Invalid: "invalid" } as const;
export type PreviewVerdict = (typeof PreviewVerdict)[keyof typeof PreviewVerdict];

/** The rule that decided, or why there is no answer. */
export const PreviewRule = {
  Denied: ComputerRestrictionRule.Deny,
  NotInAllowList: ComputerRestrictionRule.NotInAllowList,
  Allowed: "allowed",
  BadPatterns: "bad_patterns",
} as const;
export type PreviewRule = (typeof PreviewRule)[keyof typeof PreviewRule];

export type WindowPreview = { readonly verdict: PreviewVerdict; readonly rule: PreviewRule; readonly text: string };

/** What the draft would do with a sample window (its process file name and its title): deny wins, an allow list lets only the windows it names, no pattern in a deny list lets every window. */
export function previewWindow(draft: ProfileDraft, sample: { readonly processName: string; readonly title: string }): WindowPreview {
  const parsed = parseComputerProfilePatterns(patternLines(draft.patterns));
  if (!parsed.ok) {
    return { verdict: PreviewVerdict.Invalid, rule: PreviewRule.BadPatterns, text: "Fix the patterns to see the answer" };
  }
  const verdict = computerRestrictionVerdict(
    { profiles: [{ id: "draft", name: "this profile", revision: "draft", mode: draft.mode, patterns: parsed.patterns }] },
    { processName: sample.processName.trim(), title: sample.title },
  );
  if (verdict.allowed) {
    return { verdict: PreviewVerdict.Allowed, rule: PreviewRule.Allowed, text: draft.mode === ComputerAccessProfileMode.AllowList ? "Allowed: the window is on the allow list" : "Allowed: the window is not on the deny list" };
  }
  return verdict.rule === ComputerRestrictionRule.Deny
    ? { verdict: PreviewVerdict.Refused, rule: PreviewRule.Denied, text: "Refused: the window is on the deny list" }
    : { verdict: PreviewVerdict.Refused, rule: PreviewRule.NotInAllowList, text: "Refused: the window is not on the allow list" };
}
