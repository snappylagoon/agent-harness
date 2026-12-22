import { AiOutputModality } from "@agent-harness/core/BrowserInput";
import { EMBEDDING_NONE } from "@agent-harness/protocol/EmbeddingChange";
import type { MethodResult } from "@agent-harness/client-sdk";

export type EmbeddingState = MethodResult<"embedding.get">;

/**
 * The page's draft of a change, as one state machine.
 *
 * | state      | event                | next       |
 * |------------|----------------------|------------|
 * | viewing, failed | pick            | viewing (the pick)    |
 * | viewing, failed | save (a model)  | confirming (the dialog opens) |
 * | viewing, failed | save (none)     | saving (nothing is re-embedded, so nothing to confirm) |
 * | confirming | cancel               | viewing (the pick stays) |
 * | confirming | confirm              | saving     |
 * | saving     | saved                | viewing (no pick) |
 * | saving     | rejected             | failed (the pick stays, with the host's words) |
 *
 * Any other event in a state is ignored: a second click while saving does nothing.
 */
export const EmbeddingsPhase = { Viewing: "viewing", Confirming: "confirming", Saving: "saving", Failed: "failed" } as const;
export type EmbeddingsPhase = (typeof EmbeddingsPhase)[keyof typeof EmbeddingsPhase];

export type EmbeddingsDraft =
  | { readonly phase: typeof EmbeddingsPhase.Viewing; readonly picked: string | null }
  | { readonly phase: typeof EmbeddingsPhase.Confirming; readonly picked: string }
  | { readonly phase: typeof EmbeddingsPhase.Saving; readonly picked: string }
  | { readonly phase: typeof EmbeddingsPhase.Failed; readonly picked: string; readonly message: string };

export const EmbeddingsEventKind = { Pick: "pick", Save: "save", Cancel: "cancel", Confirm: "confirm", Saved: "saved", Rejected: "rejected" } as const;
export type EmbeddingsEventKind = (typeof EmbeddingsEventKind)[keyof typeof EmbeddingsEventKind];

export type EmbeddingsEvent =
  | { readonly kind: typeof EmbeddingsEventKind.Pick; readonly model: string }
  | { readonly kind: typeof EmbeddingsEventKind.Save }
  | { readonly kind: typeof EmbeddingsEventKind.Cancel }
  | { readonly kind: typeof EmbeddingsEventKind.Confirm }
  | { readonly kind: typeof EmbeddingsEventKind.Saved }
  | { readonly kind: typeof EmbeddingsEventKind.Rejected; readonly message: string };

export const INITIAL_EMBEDDINGS_DRAFT: EmbeddingsDraft = { phase: EmbeddingsPhase.Viewing, picked: null };

/** `current` is the model the host uses now (`none` or an address). */
export function reduceEmbeddings(draft: EmbeddingsDraft, event: EmbeddingsEvent, current: string): EmbeddingsDraft {
  const K = EmbeddingsEventKind;
  switch (draft.phase) {
    case EmbeddingsPhase.Viewing:
    case EmbeddingsPhase.Failed:
      if (event.kind === K.Pick) return { phase: EmbeddingsPhase.Viewing, picked: event.model };
      if (event.kind === K.Save && draft.picked !== null && draft.picked !== current) {
        return { phase: draft.picked === EMBEDDING_NONE ? EmbeddingsPhase.Saving : EmbeddingsPhase.Confirming, picked: draft.picked };
      }
      return draft;
    case EmbeddingsPhase.Confirming:
      if (event.kind === K.Cancel) return { phase: EmbeddingsPhase.Viewing, picked: draft.picked };
      return event.kind === K.Confirm ? { phase: EmbeddingsPhase.Saving, picked: draft.picked } : draft;
    case EmbeddingsPhase.Saving:
      if (event.kind === K.Saved) return INITIAL_EMBEDDINGS_DRAFT;
      return event.kind === K.Rejected ? { phase: EmbeddingsPhase.Failed, picked: draft.picked, message: event.message } : draft;
    default: {
      const never: never = draft;
      return never;
    }
  }
}

/** What the picker shows: the pick, else what the host uses. */
export const shownModel = (draft: EmbeddingsDraft, current: string): string => draft.picked ?? current;

export const canSave = (draft: EmbeddingsDraft, current: string): boolean =>
  (draft.phase === EmbeddingsPhase.Viewing || draft.phase === EmbeddingsPhase.Failed) && draft.picked !== null && draft.picked !== current;

export const dialogOpen = (draft: EmbeddingsDraft): boolean => draft.phase === EmbeddingsPhase.Confirming;

export const busy = (draft: EmbeddingsDraft): boolean => draft.phase === EmbeddingsPhase.Saving;

/** The picker's value: its empty value is the `none` choice. */
export const pickerValue = (model: string): string => (model === EMBEDDING_NONE ? "" : model);
export const modelOfPicker = (value: string): string => (value === "" ? EMBEDDING_NONE : value);

export const NONE_LABEL = "None (search by words only)";

export function currentText(state: EmbeddingState): string {
  if (state.model === EMBEDDING_NONE) return "None. Search uses words only.";
  return state.dimensions === null ? state.model : `${state.model}, ${state.dimensions} values per vector`;
}

/** The progress line, or null when there is nothing to say (no model, or nothing stored yet). */
export function progressText(state: EmbeddingState): string | null {
  const progress = state.progress;
  if (state.model === EMBEDDING_NONE || progress === null || progress.total === 0) return null;
  if (progress.pending > 0) return `Re-embedding: ${progress.embedded} of ${progress.total} done, ${progress.pending} waiting. Search by meaning is partial until it ends.`;
  return progress.givenUp > 0 ? `Re-embedding ended: ${progress.embedded} of ${progress.total} done, ${progress.givenUp} given up after repeated errors.` : `Re-embedding done: ${progress.embedded} items are embedded.`;
}

export const embeddingBusy = (state: EmbeddingState): boolean => (state.progress?.pending ?? 0) > 0;

export const confirmText = (model: string): string =>
  `The host will embed all your memory, chats, summaries, files and notes again with ${model}. Search by meaning uses words only until that ends, and it costs model tokens.`;

/** An offering of the model catalogue that makes embeddings (its output modalities hold `embeddings`). */
export function isEmbeddingOffering(offering: { readonly capabilities: Readonly<Record<string, unknown>> }): boolean {
  const output = offering.capabilities["output"];
  const modalities = typeof output === "object" && output !== null ? (output as Record<string, unknown>)["modalities"] : undefined;
  const list = modalities instanceof Set ? [...modalities] : Array.isArray(modalities) ? modalities : [];
  return list.map(String).includes(AiOutputModality.Embeddings);
}
