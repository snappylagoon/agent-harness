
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

export const OutdatedReason = { Changed: "changed", Removed: "removed" } as const;
export type OutdatedReason = (typeof OutdatedReason)[keyof typeof OutdatedReason];

export type ProfileDraft = {
  readonly name: string;
  readonly description: string;
  readonly mode: BrowserAccessProfileMode;
  readonly patterns: string;
};

export type ProfileTarget = { readonly id: string; readonly revision: string };

export type ProfileSource = ProfileTarget & { readonly name: string; readonly description: string; readonly mode: BrowserAccessProfileMode; readonly patterns: readonly string[] };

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

export const draftOf = (profile: ProfileSource): ProfileDraft => ({ name: profile.name, description: profile.description, mode: profile.mode, patterns: profile.patterns.join("\n") });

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

export const emptyAllowListWarning = (draft: ProfileDraft): boolean => draft.mode === BrowserAccessProfileMode.AllowList && patternLines(draft.patterns).length === 0;

const targetOf = (state: BrowserProfileEditorState): ProfileTarget | null => ("target" in state ? state.target : null);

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

export const isOpen = (state: BrowserProfileEditorState): boolean => state.kind !== BrowserProfileEditorKind.Closed;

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

export const nameClash = (state: BrowserProfileEditorState): string | null =>
  state.kind === BrowserProfileEditorKind.Failed && state.error.code === BrowserProfileErrorCode.NameTaken ? state.error.message : null;

export const patternRefusal = (state: BrowserProfileEditorState): string | null =>
  state.kind === BrowserProfileEditorKind.Failed && state.error.code === BrowserProfileErrorCode.InvalidPattern ? state.error.message : null;

export const outdatedNotice = (state: BrowserProfileEditorState): string | null => {
  if (state.kind !== BrowserProfileEditorKind.Outdated) return null;
  return state.reason === OutdatedReason.Removed ? "This profile was removed. Saving creates it again." : "This profile changed since you opened it. Saving replaces the change.";
};

export const PreviewVerdict = { Allowed: "allowed", Refused: "refused", Invalid: "invalid" } as const;
export type PreviewVerdict = (typeof PreviewVerdict)[keyof typeof PreviewVerdict];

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
