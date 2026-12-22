import type { MethodResult } from "@agent-harness/client-sdk";
import { SYSTEM_PROMPT_BUILTIN_VERSION } from "@agent-harness/core/PromptErrors";

/** What `system_prompt.get` answers: the two texts, the built-in text, the revision and the last versions (newest first). */
export type SystemPromptState = MethodResult<"system_prompt.get">;
export type SystemPromptVersion = SystemPromptState["versions"][number];

/** The two files of the system prompt folder: `system_prompt.md` (replaces the built-in text) and `system_prompt.append.md` (added after it). */
export const SystemPromptKind = { Replacement: "replacement", Addition: "addition" } as const;
export type SystemPromptKind = (typeof SystemPromptKind)[keyof typeof SystemPromptKind];

/** Where the text in force comes from. Both files can be there at once. */
export const SystemPromptSource = { Builtin: "builtin", Replaced: "replaced", Added: "added" } as const;
export type SystemPromptSource = (typeof SystemPromptSource)[keyof typeof SystemPromptSource];

export const SYSTEM_PROMPT_SOURCE_LABEL: Readonly<Record<SystemPromptSource, string>> = {
  [SystemPromptSource.Builtin]: "Built-in",
  [SystemPromptSource.Replaced]: "Replaced",
  [SystemPromptSource.Added]: "Added to",
};

export function sourcesOf(state: Pick<SystemPromptState, "replacement" | "addition">): readonly SystemPromptSource[] {
  const sources = [
    ...(state.replacement === null ? [] : [SystemPromptSource.Replaced]),
    ...(state.addition === null ? [] : [SystemPromptSource.Added]),
  ];
  return sources.length === 0 ? [SystemPromptSource.Builtin] : sources;
}

/** One text of the system prompt in one version: a replacement of the built-in text, or the addition. `null` is "no file". */
export type SystemPromptTexts = { readonly replacement: string | null; readonly addition: string | null };

/** The editor shows the text read-only (View) or lets the person change it (Edit); the same CodeMirror view stays in both. */
export const SystemPromptMode = { View: "view", Edit: "edit" } as const;
export type SystemPromptMode = (typeof SystemPromptMode)[keyof typeof SystemPromptMode];

/** What a diff is against. `Previous` is the row below the selected one in the history. */
export const CompareKind = { Previous: "previous", Current: "current", Version: "version" } as const;
export type CompareKind = (typeof CompareKind)[keyof typeof CompareKind];
export type Compare =
  | { readonly kind: typeof CompareKind.Previous }
  | { readonly kind: typeof CompareKind.Current }
  | { readonly kind: typeof CompareKind.Version; readonly version: number };

export const PREVIOUS: Compare = { kind: CompareKind.Previous };

/**
 * The dialog of the system prompt: two texts (Prompt and Addition), a view/edit mode, the history of versions and a diff of one version.
 * A text is saved by one button, as a host-wide file; every save that changes a text adds a version (the host keeps the last 8).
 *
 * Drafts hold the edited text of each tab (none: the tab shows the host's text). `ticket` counts the saves, so a late answer of an old save is ignored.
 *
 * | phase      | event                    | next                                                                         |
 * |------------|--------------------------|------------------------------------------------------------------------------|
 * | idle, failed | edit (edit mode)       | idle, the draft of the tab set (or dropped when it is the host's text)       |
 * | idle, failed, comparing | set mode    | the mode (the diff keeps showing; the mode applies to the editor)            |
 * | idle, failed, comparing | select tab  | the tab (a diff follows the tab)                                             |
 * | idle, failed, comparing | toggle history | idle with the column opened or closed (from a diff: closed)               |
 * | idle, failed, comparing | select version | comparing it against Previous; the same version again: idle               |
 * | comparing  | set compare              | comparing against the new target                                             |
 * | comparing  | deselect                 | idle, the column stays open                                                  |
 * | idle, failed | save (with drafts)     | saving (ticket + 1; both texts are sent)                                     |
 * | comparing  | restore (not in force)   | saving (ticket + 1; the texts of that version are sent; drafts are dropped)  |
 * | saving     | saved (same ticket)      | idle with the host's new view and no drafts                                  |
 * | saving     | rejected (same ticket)   | failed (drafts kept, with the host's words)                                  |
 * | any but closed | sync (host view)     | the view replaced; a draft equal to the host's text is dropped               |
 * | idle, failed, comparing | request close | closed; with drafts: discarding                                          |
 * | discarding | keep editing             | back to idle or to the diff it came from                                     |
 * | discarding | discard                  | closed                                                                       |
 *
 * Any other event in a phase is ignored: a second save while saving does nothing, an answer of an old ticket does nothing, and closed is final.
 */
export const SystemPromptPhase = { Idle: "idle", Comparing: "comparing", Saving: "saving", Failed: "failed", Discarding: "discarding", Closed: "closed" } as const;
export type SystemPromptPhase = (typeof SystemPromptPhase)[keyof typeof SystemPromptPhase];

export type Drafts = { readonly replacement?: string; readonly addition?: string };
export type Resume = { readonly selected: number; readonly compare: Compare } | null;

type Base = {
  readonly host: SystemPromptState;
  readonly mode: SystemPromptMode;
  readonly tab: SystemPromptKind;
  readonly history: boolean;
  readonly drafts: Drafts;
  readonly ticket: number;
};

export type SystemPromptModel =
  | (Base & { readonly phase: typeof SystemPromptPhase.Idle })
  | (Base & { readonly phase: typeof SystemPromptPhase.Comparing; readonly selected: number; readonly compare: Compare })
  | (Base & { readonly phase: typeof SystemPromptPhase.Saving; readonly restoring: boolean })
  | (Base & { readonly phase: typeof SystemPromptPhase.Failed; readonly message: string })
  | (Base & { readonly phase: typeof SystemPromptPhase.Discarding; readonly resume: Resume })
  | (Base & { readonly phase: typeof SystemPromptPhase.Closed });

export const SystemPromptEventKind = {
  Edit: "edit",
  SetMode: "set_mode",
  SelectTab: "select_tab",
  ToggleHistory: "toggle_history",
  SelectVersion: "select_version",
  SetCompare: "set_compare",
  Deselect: "deselect",
  Save: "save",
  Restore: "restore",
  Saved: "saved",
  Rejected: "rejected",
  Sync: "sync",
  RequestClose: "request_close",
  KeepEditing: "keep_editing",
  Discard: "discard",
} as const;
export type SystemPromptEventKind = (typeof SystemPromptEventKind)[keyof typeof SystemPromptEventKind];

export type SystemPromptEvent =
  | { readonly kind: typeof SystemPromptEventKind.Edit; readonly text: string }
  | { readonly kind: typeof SystemPromptEventKind.SetMode; readonly mode: SystemPromptMode }
  | { readonly kind: typeof SystemPromptEventKind.SelectTab; readonly tab: SystemPromptKind }
  | { readonly kind: typeof SystemPromptEventKind.ToggleHistory }
  | { readonly kind: typeof SystemPromptEventKind.SelectVersion; readonly version: number }
  | { readonly kind: typeof SystemPromptEventKind.SetCompare; readonly compare: Compare }
  | { readonly kind: typeof SystemPromptEventKind.Deselect }
  | { readonly kind: typeof SystemPromptEventKind.Save }
  | { readonly kind: typeof SystemPromptEventKind.Restore }
  | { readonly kind: typeof SystemPromptEventKind.Saved; readonly ticket: number; readonly host: SystemPromptState }
  | { readonly kind: typeof SystemPromptEventKind.Rejected; readonly ticket: number; readonly message: string }
  | { readonly kind: typeof SystemPromptEventKind.Sync; readonly host: SystemPromptState }
  | { readonly kind: typeof SystemPromptEventKind.RequestClose }
  | { readonly kind: typeof SystemPromptEventKind.KeepEditing }
  | { readonly kind: typeof SystemPromptEventKind.Discard };

export const initialModel = (host: SystemPromptState): SystemPromptModel => ({
  phase: SystemPromptPhase.Idle,
  host,
  mode: SystemPromptMode.View,
  tab: SystemPromptKind.Replacement,
  history: false,
  drafts: {},
  ticket: 0,
});

/** What a tab shows when the host has no file for it: the built-in text for the prompt, nothing for the addition. */
const startOf = (host: SystemPromptState, tab: SystemPromptKind): string => (tab === SystemPromptKind.Replacement ? host.builtin : "");
const homeOf = (host: SystemPromptState, tab: SystemPromptKind): string => host[tab] ?? startOf(host, tab);

/** The text a tab shows: the draft, else the host's file, else the start. */
export const shownText = (model: SystemPromptModel, tab: SystemPromptKind = model.tab): string => model.drafts[tab] ?? homeOf(model.host, tab);

export const isDirty = (model: SystemPromptModel): boolean => model.drafts.replacement !== undefined || model.drafts.addition !== undefined;
export const tabIsDirty = (model: SystemPromptModel, tab: SystemPromptKind): boolean => model.drafts[tab] !== undefined;

/** What `system_prompt.set` takes for a text: a blank text removes the file. */
export const wireText = (text: string): string | null => (text.trim() === "" ? null : text);

/** Both texts as the host would hold them after a save of the drafts. */
export const draftTexts = (model: SystemPromptModel): SystemPromptTexts => ({
  replacement: model.drafts.replacement === undefined ? model.host.replacement : wireText(model.drafts.replacement),
  addition: model.drafts.addition === undefined ? model.host.addition : wireText(model.drafts.addition),
});

const dropEqual = (host: SystemPromptState, drafts: Drafts): Drafts => ({
  ...(drafts.replacement === undefined || drafts.replacement === homeOf(host, SystemPromptKind.Replacement) ? {} : { replacement: drafts.replacement }),
  ...(drafts.addition === undefined || drafts.addition === homeOf(host, SystemPromptKind.Addition) ? {} : { addition: drafts.addition }),
});

/** A row of the history: a stored version, or Built-in (number 0, both texts null, always there). */
export type VersionRow = SystemPromptTexts & { readonly version: number; readonly at: string | null };

export const BUILTIN_ROW: VersionRow = { version: SYSTEM_PROMPT_BUILTIN_VERSION, at: null, replacement: null, addition: null };

/** The history, newest first, with Built-in as the last row. */
export const versionRows = (host: SystemPromptState): readonly VersionRow[] => [...host.versions, BUILTIN_ROW];

/** The number of the version whose texts are the files now; null when the files were changed outside the app. */
export function versionInForce(host: SystemPromptState): number | null {
  const latest = host.versions[0] ?? BUILTIN_ROW;
  return latest.replacement === host.replacement && latest.addition === host.addition ? latest.version : null;
}

const rowOf = (host: SystemPromptState, version: number): VersionRow | undefined => versionRows(host).find((row) => row.version === version);

/** The text of a tab in a row of the history. */
export const rowText = (host: SystemPromptState, row: VersionRow, tab: SystemPromptKind): string => row[tab] ?? startOf(host, tab);

export const versionLabel = (version: number): string => (version === SYSTEM_PROMPT_BUILTIN_VERSION ? "Built-in" : `v${version}`);

export type DiffAgainst = { readonly label: string; readonly text: string };

/** The text a diff of the selected version is against, with its name. */
export function diffAgainst(model: SystemPromptModel & { readonly phase: typeof SystemPromptPhase.Comparing }): DiffAgainst {
  const { host, selected, compare, tab } = model;
  const rows = versionRows(host);
  if (compare.kind === CompareKind.Current) return { label: "Current", text: homeOf(host, tab) };
  const index = rows.findIndex((row) => row.version === selected);
  const target = compare.kind === CompareKind.Version ? rowOf(host, compare.version) : rows[Math.min(index + 1, rows.length - 1)];
  const row = target ?? BUILTIN_ROW;
  return { label: versionLabel(row.version), text: rowText(host, row, tab) };
}

export const selectedText = (model: SystemPromptModel & { readonly phase: typeof SystemPromptPhase.Comparing }): string => rowText(model.host, rowOf(model.host, model.selected) ?? BUILTIN_ROW, model.tab);

/** The values of the "Compare with" select: `previous`, `current` or `v3` (`v0` is Built-in). */
export const compareValue = (compare: Compare): string => (compare.kind === CompareKind.Version ? `v${compare.version}` : compare.kind);

export function parseCompare(value: string): Compare {
  if (value === CompareKind.Current) return { kind: CompareKind.Current };
  const match = /^v(\d+)$/.exec(value);
  return match === null ? PREVIOUS : { kind: CompareKind.Version, version: Number(match[1]) };
}

export type CompareOption = { readonly value: string; readonly label: string };

/** Previous, Current and every other row of the history. */
export function compareOptions(host: SystemPromptState, selected: number): readonly CompareOption[] {
  return [
    { value: compareValue(PREVIOUS), label: "Previous" },
    { value: CompareKind.Current, label: "Current" },
    ...versionRows(host).filter((row) => row.version !== selected).map((row) => ({ value: `v${row.version}`, label: versionLabel(row.version) })),
  ];
}

const settled = (phase: SystemPromptModel["phase"]): boolean => phase === SystemPromptPhase.Idle || phase === SystemPromptPhase.Failed;

const base = (model: SystemPromptModel): Base => ({ host: model.host, mode: model.mode, tab: model.tab, history: model.history, drafts: model.drafts, ticket: model.ticket });

const idle = (model: SystemPromptModel, change: Partial<Base> = {}): SystemPromptModel => ({ ...base(model), ...change, phase: SystemPromptPhase.Idle });

const comparing = (model: SystemPromptModel, selected: number, compare: Compare): SystemPromptModel => ({ ...base(model), history: true, phase: SystemPromptPhase.Comparing, selected, compare });

const startSave = (model: SystemPromptModel, restoring: boolean, change: Partial<Base>): SystemPromptModel => ({ ...base(model), ...change, ticket: model.ticket + 1, phase: SystemPromptPhase.Saving, restoring });

const resumeOf = (model: SystemPromptModel): Resume => (model.phase === SystemPromptPhase.Comparing ? { selected: model.selected, compare: model.compare } : null);

export function reduceSystemPrompt(model: SystemPromptModel, event: SystemPromptEvent): SystemPromptModel {
  const K = SystemPromptEventKind;
  const P = SystemPromptPhase;
  const writable = model.host.writable;
  switch (event.kind) {
    case K.Edit: {
      if (!settled(model.phase) || model.mode !== SystemPromptMode.Edit || !writable) return model;
      const drafts: { replacement?: string; addition?: string } = { ...model.drafts };
      if (event.text === homeOf(model.host, model.tab)) delete drafts[model.tab];
      else drafts[model.tab] = event.text;
      return idle(model, { drafts });
    }
    case K.SetMode:
      if (model.phase === P.Saving || model.phase === P.Discarding || model.phase === P.Closed || !writable || model.mode === event.mode) return model;
      return { ...model, mode: event.mode };
    case K.SelectTab:
      if (model.phase === P.Saving || model.phase === P.Discarding || model.phase === P.Closed || model.tab === event.tab) return model;
      return { ...model, tab: event.tab };
    case K.ToggleHistory:
      if (model.phase === P.Comparing) return idle(model, { history: false });
      if (!settled(model.phase) || model.host.versions.length === 0) return model;
      return { ...model, history: !model.history };
    case K.SelectVersion:
      if (model.phase === P.Comparing && model.selected === event.version) return idle(model, { history: true });
      if ((!settled(model.phase) && model.phase !== P.Comparing) || rowOf(model.host, event.version) === undefined) return model;
      return comparing(model, event.version, PREVIOUS);
    case K.SetCompare:
      return model.phase === P.Comparing ? { ...model, compare: event.compare } : model;
    case K.Deselect:
      return model.phase === P.Comparing ? idle(model, { history: true }) : model;
    case K.Save:
      if (!settled(model.phase) || !writable || !isDirty(model)) return model;
      return startSave(model, false, {});
    case K.Restore:
      if (model.phase !== P.Comparing || !writable || model.selected === versionInForce(model.host)) return model;
      return startSave(model, true, { drafts: {} });
    case K.Saved:
      if (model.phase !== P.Saving || event.ticket !== model.ticket) return model;
      return idle(model, { host: event.host, drafts: {} });
    case K.Rejected:
      return model.phase === P.Saving && event.ticket === model.ticket ? { ...base(model), phase: P.Failed, message: event.message } : model;
    case K.Sync: {
      if (model.phase === P.Closed) return model;
      const next = { ...model, host: event.host, drafts: dropEqual(event.host, model.drafts) };
      if (model.phase === P.Comparing && rowOf(event.host, model.selected) === undefined) return idle(next, { history: true });
      return next;
    }
    case K.RequestClose:
      if (model.phase === P.Saving || model.phase === P.Discarding || model.phase === P.Closed) return model;
      return isDirty(model) ? { ...base(model), phase: P.Discarding, resume: resumeOf(model) } : { ...base(model), phase: P.Closed };
    case K.KeepEditing:
      if (model.phase !== P.Discarding) return model;
      return model.resume === null ? idle(model) : comparing(model, model.resume.selected, model.resume.compare);
    case K.Discard:
      return model.phase === P.Discarding ? { ...base(model), phase: P.Closed } : model;
    default: {
      const never: never = event;
      return never;
    }
  }
}

/** The button that saves shows while there is something to save, and while it saves. */
export const showsSave = (model: SystemPromptModel): boolean => model.host.writable && (model.phase === SystemPromptPhase.Saving || (settled(model.phase) && isDirty(model)));
export const saving = (model: SystemPromptModel): boolean => model.phase === SystemPromptPhase.Saving;
/** The eye/pencil switch is offered where there is an editor to switch. */
export const canSwitchMode = (model: SystemPromptModel): boolean => model.host.writable && settled(model.phase);
export const canShowHistory = (model: SystemPromptModel): boolean => model.host.versions.length > 0 && model.phase !== SystemPromptPhase.Closed;
/** Restore is offered for a version that is not the one in force. */
export const canRestore = (model: SystemPromptModel): boolean => model.phase === SystemPromptPhase.Comparing && model.host.writable && model.selected !== versionInForce(model.host);
/** The text can be typed into: edit mode, and not while it saves or a diff shows. */
export const editable = (model: SystemPromptModel): boolean => model.mode === SystemPromptMode.Edit && model.host.writable && settled(model.phase);
export const discarding = (model: SystemPromptModel): boolean => model.phase === SystemPromptPhase.Discarding;
export const closed = (model: SystemPromptModel): boolean => model.phase === SystemPromptPhase.Closed;
export const failure = (model: SystemPromptModel): string | null => (model.phase === SystemPromptPhase.Failed ? model.message : null);

/** What a Restore saves: both texts of the selected version. */
export const restoreTexts = (model: SystemPromptModel & { readonly phase: typeof SystemPromptPhase.Comparing }): SystemPromptTexts => {
  const row = rowOf(model.host, model.selected) ?? BUILTIN_ROW;
  return { replacement: row.replacement, addition: row.addition };
};
