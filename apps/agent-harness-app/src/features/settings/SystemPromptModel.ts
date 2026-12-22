import type { MethodResult } from "@agent-harness/client-sdk";

export type SystemPromptState = MethodResult<"system_prompt.get">;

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

/**
 * One text of the system prompt, edited in a dialog and saved at once (a host-wide file, not a type setting).
 *
 * `saved` is the text of the file (null: no file). `start` is what the editor shows while there is no file: the built-in
 * text for the replacement, nothing for the addition. `ticket` counts the saves, so a late answer of an old save is ignored.
 *
 * | phase          | event                | next                                                   |
 * |----------------|----------------------|--------------------------------------------------------|
 * | clean, dirty, failed | edit           | clean when the text is the shown text, else dirty      |
 * | dirty, failed  | save                 | saving (ticket + 1)                                    |
 * | clean, dirty, failed | ask reset      | confirming reset                                       |
 * | confirming reset | cancel reset       | clean or dirty (the text is kept)                      |
 * | confirming reset | confirm reset      | saving (ticket + 1; the file is removed)               |
 * | saving         | saved (same ticket)  | clean with the new file text                           |
 * | saving         | rejected (same ticket) | failed (the text is kept, with the host's words)     |
 * | any            | sync (host text)     | clean when nothing is edited; an edit is kept          |
 *
 * Any other event in a phase is ignored: a second click while saving does nothing, and an answer of an old ticket does nothing.
 */
export const SystemPromptPhase = { Clean: "clean", Dirty: "dirty", Saving: "saving", Failed: "failed", ConfirmingReset: "confirming_reset" } as const;
export type SystemPromptPhase = (typeof SystemPromptPhase)[keyof typeof SystemPromptPhase];

type Base = { readonly saved: string | null; readonly start: string; readonly ticket: number };

export type SystemPromptDraft =
  | (Base & { readonly phase: typeof SystemPromptPhase.Clean })
  | (Base & { readonly phase: typeof SystemPromptPhase.Dirty; readonly text: string })
  | (Base & { readonly phase: typeof SystemPromptPhase.Saving; readonly text: string; readonly removing: boolean })
  | (Base & { readonly phase: typeof SystemPromptPhase.Failed; readonly text: string; readonly message: string })
  | (Base & { readonly phase: typeof SystemPromptPhase.ConfirmingReset; readonly text: string });

export const SystemPromptEventKind = {
  Edit: "edit",
  Save: "save",
  AskReset: "ask_reset",
  CancelReset: "cancel_reset",
  ConfirmReset: "confirm_reset",
  Saved: "saved",
  Rejected: "rejected",
  Sync: "sync",
} as const;
export type SystemPromptEventKind = (typeof SystemPromptEventKind)[keyof typeof SystemPromptEventKind];

export type SystemPromptEvent =
  | { readonly kind: typeof SystemPromptEventKind.Edit; readonly text: string }
  | { readonly kind: typeof SystemPromptEventKind.Save }
  | { readonly kind: typeof SystemPromptEventKind.AskReset }
  | { readonly kind: typeof SystemPromptEventKind.CancelReset }
  | { readonly kind: typeof SystemPromptEventKind.ConfirmReset }
  | { readonly kind: typeof SystemPromptEventKind.Saved; readonly ticket: number; readonly saved: string | null }
  | { readonly kind: typeof SystemPromptEventKind.Rejected; readonly ticket: number; readonly message: string }
  | { readonly kind: typeof SystemPromptEventKind.Sync; readonly saved: string | null; readonly start: string };

export const initialDraft = (saved: string | null, start: string): SystemPromptDraft => ({ phase: SystemPromptPhase.Clean, saved, start, ticket: 0 });

/** The text the editor shows. */
export const shownText = (draft: SystemPromptDraft): string => (draft.phase === SystemPromptPhase.Clean ? (draft.saved ?? draft.start) : draft.text);

const home = (draft: Base): string => draft.saved ?? draft.start;

const settle = (base: Base, text: string): SystemPromptDraft =>
  text === home(base) ? { phase: SystemPromptPhase.Clean, ...base } : { phase: SystemPromptPhase.Dirty, ...base, text };

export function reduceSystemPrompt(draft: SystemPromptDraft, event: SystemPromptEvent): SystemPromptDraft {
  const K = SystemPromptEventKind;
  const P = SystemPromptPhase;
  const base: Base = { saved: draft.saved, start: draft.start, ticket: draft.ticket };
  if (event.kind === K.Sync) {
    const next: Base = { saved: event.saved, start: event.start, ticket: draft.ticket };
    if (draft.phase === P.Clean) return { phase: P.Clean, ...next };
    if (draft.phase === P.Dirty) return settle(next, draft.text);
    return { ...draft, saved: next.saved, start: next.start };
  }
  switch (draft.phase) {
    case P.Clean:
    case P.Dirty:
    case P.Failed:
      if (event.kind === K.Edit) return settle(base, event.text);
      if (event.kind === K.Save && draft.phase !== P.Clean) return { phase: P.Saving, ...base, ticket: draft.ticket + 1, text: draft.text, removing: false };
      if (event.kind === K.AskReset) return { phase: P.ConfirmingReset, ...base, text: shownText(draft) };
      return draft;
    case P.ConfirmingReset:
      if (event.kind === K.CancelReset) return settle(base, draft.text);
      return event.kind === K.ConfirmReset ? { phase: P.Saving, ...base, ticket: draft.ticket + 1, text: draft.text, removing: true } : draft;
    case P.Saving:
      if (event.kind === K.Saved && event.ticket === draft.ticket) return { phase: P.Clean, ...base, saved: event.saved };
      if (event.kind === K.Rejected && event.ticket === draft.ticket) return { phase: P.Failed, ...base, text: draft.text, message: event.message };
      return draft;
    default: {
      const never: never = draft;
      return never;
    }
  }
}

export const canSave = (draft: SystemPromptDraft): boolean => draft.phase === SystemPromptPhase.Dirty || draft.phase === SystemPromptPhase.Failed;
export const saving = (draft: SystemPromptDraft): boolean => draft.phase === SystemPromptPhase.Saving;
export const confirmingReset = (draft: SystemPromptDraft): boolean => draft.phase === SystemPromptPhase.ConfirmingReset;
/** Reset removes a file, so it is offered only while there is one. */
export const canReset = (draft: SystemPromptDraft): boolean => draft.saved !== null && draft.phase !== SystemPromptPhase.Saving && draft.phase !== SystemPromptPhase.ConfirmingReset;
export const failure = (draft: SystemPromptDraft): string | null => (draft.phase === SystemPromptPhase.Failed ? draft.message : null);

/** What `system_prompt.set` takes for a text: a blank text removes the file. */
export const wireText = (text: string): string | null => (text.trim() === "" ? null : text);
