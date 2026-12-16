// The lifecycle of the browser access profile editor as one pure reducer (docs/BROWSER_PROFILES.md). A profile is a name, a description,
// a mode and host patterns (one per line in the draft); the editor holds a draft until the host accepts it. A profile is the host's to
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
  BROWSER_PROFILE_LIMITS, BrowserProfilePatternProblem, browserProfileVerdict, BrowserProfileVerdict, parseBrowserProfilePatterns,
} from "@agent-harness/protocol/BrowserAutomation";

import { automationOrigin } from "@agent-harness/protocol/AutomationExecution";

import { BrowserAccessProfileMode, BrowserProfileErrorCode } from "../../../../../packages/core/src/BrowserProfiles";

export const BrowserProfileEditorKind = { Closed: "closed", New: "new", Editing: "editing", Outdated: "outdated", Saving: "saving", Failed: "failed" } as const;
export type BrowserProfileEditorKind = (typeof BrowserProfileEditorKind)[keyof typeof BrowserProfileEditorKind];

export const BrowserProfileEventKind = {
  OpenNew: "open_new",
  OpenEdit: "open_edit",
  Change: "change",
  Save: "save",
  Saved: "saved",
  Rejected: "rejected",
  Cancel: "cancel",
  Outdated: "outdated",
} as const;
export type BrowserProfileEventKind = (typeof BrowserProfileEventKind)[keyof typeof BrowserProfileEventKind];

/** Why an open draft is out of date: its profile was written by someone else, or it is gone. */
export const OutdatedReason = { Changed: "changed", Removed: "removed" } as const;
export type OutdatedReason = (typeof OutdatedReason)[keyof typeof OutdatedReason];

/** What the form holds: `patterns` is the text of the box, one host pattern per line. */
export type ProfileDraft = {
  readonly name: string;
  readonly description: string;
  readonly mode: BrowserAccessProfileMode;
  readonly patterns: string;
};

/** The profile a draft was opened on: its id and the revision it had then. */
export type ProfileTarget = { readonly id: string; readonly revision: string };

/** A profile as the editor opens it (the wire's view, in camelCase). */
export type ProfileSource = ProfileTarget & { readonly name: string; readonly description: string; readonly mode: BrowserAccessProfileMode; readonly patterns: readonly string[] };

/** Why the host refused: a code of `BrowserProfileErrorCode` or another one, and the words to show. */
export type ProfileError = { readonly code: string; readonly message: string };

export type BrowserProfileEditorState =
  | { readonly kind: typeof BrowserProfileEditorKind.Closed }
  | { readonly kind: typeof BrowserProfileEditorKind.New; readonly draft: ProfileDraft }
  | { readonly kind: typeof BrowserProfileEditorKind.Editing; readonly target: ProfileTarget; readonly draft: ProfileDraft }
  | { readonly kind: typeof BrowserProfileEditorKind.Outdated; readonly target: ProfileTarget; readonly draft: ProfileDraft; readonly reason: OutdatedReason }
  | { readonly kind: typeof BrowserProfileEditorKind.Saving; readonly target: ProfileTarget | null; readonly draft: ProfileDraft }
  | { readonly kind: typeof BrowserProfileEditorKind.Failed; readonly target: ProfileTarget | null; readonly draft: ProfileDraft; readonly error: ProfileError };

export type BrowserProfileEvent =
  | { readonly kind: typeof BrowserProfileEventKind.OpenNew }
  | { readonly kind: typeof BrowserProfileEventKind.OpenEdit; readonly profile: ProfileSource }
  | { readonly kind: typeof BrowserProfileEventKind.Change; readonly patch: Partial<ProfileDraft> }
  | { readonly kind: typeof BrowserProfileEventKind.Save }
  | { readonly kind: typeof BrowserProfileEventKind.Saved }
  | { readonly kind: typeof BrowserProfileEventKind.Rejected; readonly error: ProfileError }
  | { readonly kind: typeof BrowserProfileEventKind.Cancel }
  | { readonly kind: typeof BrowserProfileEventKind.Outdated; readonly reason: OutdatedReason };

export const CLOSED_BROWSER_PROFILE_EDITOR: BrowserProfileEditorState = { kind: BrowserProfileEditorKind.Closed };

export const emptyProfileDraft = (): ProfileDraft => ({ name: "", description: "", mode: BrowserAccessProfileMode.DenyList, patterns: "" });

/** The draft of a profile: the patterns one per line. */
export const draftOf = (profile: ProfileSource): ProfileDraft => ({ name: profile.name, description: profile.description, mode: profile.mode, patterns: profile.patterns.join("\n") });

/** The entries of the pattern box: one per line, trimmed, blank lines dropped. */
export const patternLines = (text: string): string[] => text.split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== "");

export type DraftErrors = { readonly name: string | null; readonly description: string | null; readonly patterns: string | null };

const NO_ERRORS: DraftErrors = { name: null, description: null, patterns: null };

const patternProblemText = (problem: BrowserProfilePatternProblem, pattern: string): string => {
  switch (problem) {
    case BrowserProfilePatternProblem.Empty:
      return "A pattern is empty";
    case BrowserProfilePatternProblem.TooLong:
      return `"${pattern}" is longer than ${BROWSER_PROFILE_LIMITS.patternChars} characters`;
    case BrowserProfilePatternProblem.Malformed:
      return `"${pattern}" is not a host: use a name such as example.com or *.example.com (no scheme, port, path or IP address)`;
    case BrowserProfilePatternProblem.TooMany:
      return `At most ${BROWSER_PROFILE_LIMITS.patterns} patterns`;
  }
};

/** The inline refusals of a draft (null where the field is fine); the host checks again on save. */
export function draftErrors(draft: ProfileDraft): DraftErrors {
  const name = draft.name.trim();
  let nameText: string | null = null;
  if (name === "" || !/[\p{L}\p{N}]/u.test(name)) {
    nameText = "Give the profile a name with a letter or a digit";
  } else if (name.length > BROWSER_PROFILE_LIMITS.nameChars) {
    nameText = `At most ${BROWSER_PROFILE_LIMITS.nameChars} characters`;
  }
  const descriptionText = draft.description.length > BROWSER_PROFILE_LIMITS.descriptionChars ? `At most ${BROWSER_PROFILE_LIMITS.descriptionChars} characters` : null;
  const parsed = parseBrowserProfilePatterns(patternLines(draft.patterns));
  const patternsText = parsed.ok ? null : patternProblemText(parsed.problem, parsed.pattern);
  return nameText === null && descriptionText === null && patternsText === null ? NO_ERRORS : { name: nameText, description: descriptionText, patterns: patternsText };
}

const isValid = (draft: ProfileDraft): boolean => {
  const errors = draftErrors(draft);
  return errors.name === null && errors.description === null && errors.patterns === null;
};

/** An allow list with no pattern lets no site through: saved as it is, it blocks the browser entirely. */
export const emptyAllowListWarning = (draft: ProfileDraft): boolean => draft.mode === BrowserAccessProfileMode.AllowList && patternLines(draft.patterns).length === 0;

const targetOf = (state: BrowserProfileEditorState): ProfileTarget | null => ("target" in state ? state.target : null);

/** The state a draft goes back to after a change: a new draft, or an edit of the profile it was opened on. */
const editable = (target: ProfileTarget | null, draft: ProfileDraft): BrowserProfileEditorState =>
  target === null ? { kind: BrowserProfileEditorKind.New, draft } : { kind: BrowserProfileEditorKind.Editing, target, draft };

export function reduceBrowserProfileEditor(state: BrowserProfileEditorState, event: BrowserProfileEvent): BrowserProfileEditorState {
  switch (event.kind) {
    case BrowserProfileEventKind.OpenNew:
      return state.kind === BrowserProfileEditorKind.Saving ? state : { kind: BrowserProfileEditorKind.New, draft: emptyProfileDraft() };
    case BrowserProfileEventKind.OpenEdit:
      return state.kind === BrowserProfileEditorKind.Saving
        ? state
        : { kind: BrowserProfileEditorKind.Editing, target: { id: event.profile.id, revision: event.profile.revision }, draft: draftOf(event.profile) };
    case BrowserProfileEventKind.Change:
      switch (state.kind) {
        case BrowserProfileEditorKind.New:
        case BrowserProfileEditorKind.Editing:
        case BrowserProfileEditorKind.Outdated:
          return { ...state, draft: { ...state.draft, ...event.patch } };
        case BrowserProfileEditorKind.Failed:
          return editable(state.target, { ...state.draft, ...event.patch });
        case BrowserProfileEditorKind.Closed:
        case BrowserProfileEditorKind.Saving:
          return state;
      }
      return state;
    case BrowserProfileEventKind.Save:
      return canSave(state) && "draft" in state ? { kind: BrowserProfileEditorKind.Saving, target: targetOf(state), draft: state.draft } : state;
    case BrowserProfileEventKind.Saved:
      return state.kind === BrowserProfileEditorKind.Saving ? CLOSED_BROWSER_PROFILE_EDITOR : state;
    case BrowserProfileEventKind.Rejected:
      return state.kind === BrowserProfileEditorKind.Saving ? { kind: BrowserProfileEditorKind.Failed, target: state.target, draft: state.draft, error: event.error } : state;
    case BrowserProfileEventKind.Cancel:
      return CLOSED_BROWSER_PROFILE_EDITOR;
    case BrowserProfileEventKind.Outdated:
      return state.kind === BrowserProfileEditorKind.Editing ? { kind: BrowserProfileEditorKind.Outdated, target: state.target, draft: state.draft, reason: event.reason } : state;
  }
}

/** The editor is showing (a draft is held in any state but Closed). */
export const isOpen = (state: BrowserProfileEditorState): boolean => state.kind !== BrowserProfileEditorKind.Closed;

/** Save is offered when the draft is valid and no save is under way. */
export const canSave = (state: BrowserProfileEditorState): boolean => {
  switch (state.kind) {
    case BrowserProfileEditorKind.New:
    case BrowserProfileEditorKind.Editing:
    case BrowserProfileEditorKind.Outdated:
    case BrowserProfileEditorKind.Failed:
      return isValid(state.draft);
    case BrowserProfileEditorKind.Closed:
    case BrowserProfileEditorKind.Saving:
      return false;
  }
};

/** A refusal about the name (a clash), to show beside the name field. */
export const nameClash = (state: BrowserProfileEditorState): string | null =>
  state.kind === BrowserProfileEditorKind.Failed && state.error.code === BrowserProfileErrorCode.NameTaken ? state.error.message : null;

/** A refusal about a pattern the host found malformed (the inline check should have caught it), to show beside the pattern box. */
export const patternRefusal = (state: BrowserProfileEditorState): string | null =>
  state.kind === BrowserProfileEditorKind.Failed && state.error.code === BrowserProfileErrorCode.InvalidPattern ? state.error.message : null;

/** The words over the draft when the edited profile changed or vanished, or null. */
export const outdatedNotice = (state: BrowserProfileEditorState): string | null => {
  if (state.kind !== BrowserProfileEditorKind.Outdated) return null;
  return state.reason === OutdatedReason.Removed ? "This profile was removed. Saving creates it again." : "This profile changed since you opened it. Saving replaces the change.";
};

export const PreviewVerdict = { Allowed: "allowed", Refused: "refused", Invalid: "invalid" } as const;
export type PreviewVerdict = (typeof PreviewVerdict)[keyof typeof PreviewVerdict];

/** The rule that decided: the always-refused origin rules, the profile's own rule, or why there is no answer. */
export const PreviewRule = {
  NotAUrl: "not_a_url",
  PublicOrigin: "public_origin",
  Denied: BrowserProfileVerdict.Denied,
  NotInAllowList: BrowserProfileVerdict.NotInAllowList,
  Allowed: BrowserProfileVerdict.Allowed,
  BadPatterns: "bad_patterns",
} as const;
export type PreviewRule = (typeof PreviewRule)[keyof typeof PreviewRule];

export type UrlPreview = { readonly verdict: PreviewVerdict; readonly rule: PreviewRule; readonly text: string };

/**
 * What the draft would do with a URL. The always-refused origin rules run first (a local, private, IP or non-web address): a profile never
 * widens them. Then the profile: deny wins, an allow list lets only its hosts through, no pattern in a deny list lets every public site.
 */
export function previewUrl(draft: ProfileDraft, sampleUrl: string): UrlPreview {
  let url: URL;
  try {
    url = new URL(sampleUrl.trim());
  } catch {
    return { verdict: PreviewVerdict.Invalid, rule: PreviewRule.NotAUrl, text: "Not a URL: write one such as https://example.com/page" };
  }
  if (automationOrigin(url.origin) === null) {
    return { verdict: PreviewVerdict.Refused, rule: PreviewRule.PublicOrigin, text: `Always refused: ${url.hostname || url.protocol} is not a public web origin, and no profile allows it` };
  }
  const parsed = parseBrowserProfilePatterns(patternLines(draft.patterns));
  if (!parsed.ok) {
    return { verdict: PreviewVerdict.Invalid, rule: PreviewRule.BadPatterns, text: "Fix the patterns to see the answer" };
  }
  const host = url.hostname.toLowerCase();
  const verdict = browserProfileVerdict({ mode: draft.mode, patterns: parsed.patterns }, host);
  switch (verdict) {
    case BrowserProfileVerdict.Denied:
      return { verdict: PreviewVerdict.Refused, rule: PreviewRule.Denied, text: `Refused: ${host} is on the deny list` };
    case BrowserProfileVerdict.NotInAllowList:
      return { verdict: PreviewVerdict.Refused, rule: PreviewRule.NotInAllowList, text: `Refused: ${host} is not on the allow list` };
    case BrowserProfileVerdict.Allowed:
      return {
        verdict: PreviewVerdict.Allowed,
        rule: PreviewRule.Allowed,
        text: draft.mode === BrowserAccessProfileMode.AllowList ? `Allowed: ${host} is on the allow list` : `Allowed: ${host} is not on the deny list`,
      };
  }
}
