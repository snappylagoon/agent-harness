import { EmbeddingChangeState as S } from "@agent-harness/protocol/EmbeddingChange";

/**
 * One change of the host-wide embedding model, as a state machine (docs/MEMORY.md, "Choosing the embedding model").
 *
 * | state       | event                     | next        |
 * |-------------|---------------------------|-------------|
 * | idle, applied, failed | submit (newer run) | probing     |
 * | probing     | resolved (same run)       | switching   |
 * | switching   | switched                  | requeueing  |
 * | requeueing  | requeued                  | applied     |
 * | probing, switching, requeueing | failed | failed      |
 *
 * Every event names its run. An event for another run, a repeated event and an event the state has no row for are ignored
 * (`applied: false`): a stale answer never moves a newer change.
 */
export type EmbeddingChange =
  | { readonly state: typeof S.Idle; readonly run: 0 }
  | { readonly state: typeof S.Probing; readonly run: number; readonly model: string }
  | { readonly state: typeof S.Switching; readonly run: number; readonly model: string; readonly dimensions: number | null }
  | { readonly state: typeof S.Requeueing; readonly run: number; readonly model: string; readonly dimensions: number | null }
  | { readonly state: typeof S.Applied; readonly run: number; readonly model: string; readonly dimensions: number | null; readonly queued: number }
  | { readonly state: typeof S.Failed; readonly run: number; readonly model: string; readonly reason: string };

export const EmbeddingChangeEventKind = {
  Submit: "submit",
  Resolved: "resolved",
  Switched: "switched",
  Requeued: "requeued",
  Failed: "failed",
} as const;
export type EmbeddingChangeEventKind = (typeof EmbeddingChangeEventKind)[keyof typeof EmbeddingChangeEventKind];
const E = EmbeddingChangeEventKind;

export type EmbeddingChangeEvent =
  | { readonly kind: typeof E.Submit; readonly run: number; readonly model: string }
  | { readonly kind: typeof E.Resolved; readonly run: number; readonly dimensions: number | null }
  | { readonly kind: typeof E.Switched; readonly run: number }
  | { readonly kind: typeof E.Requeued; readonly run: number; readonly queued: number }
  | { readonly kind: typeof E.Failed; readonly run: number; readonly reason: string };

export const IDLE_EMBEDDING_CHANGE: EmbeddingChange = { state: S.Idle, run: 0 };

/** A change is running while it probes, switches or requeues: a second `embedding.set` is refused. */
export const embeddingChangeBusy = (change: EmbeddingChange): boolean => change.state === S.Probing || change.state === S.Switching || change.state === S.Requeueing;

export function stepEmbeddingChange(change: EmbeddingChange, event: EmbeddingChangeEvent): { readonly state: EmbeddingChange; readonly applied: boolean } {
  const ignored = { state: change, applied: false } as const;
  if (event.kind === E.Submit) {
    return embeddingChangeBusy(change) || event.run <= change.run ? ignored : { state: { state: S.Probing, run: event.run, model: event.model }, applied: true };
  }
  if (event.run !== change.run) {
    return ignored;
  }
  switch (change.state) {
    case S.Probing:
      if (event.kind === E.Resolved) return { state: { state: S.Switching, run: change.run, model: change.model, dimensions: event.dimensions }, applied: true };
      return event.kind === E.Failed ? { state: { state: S.Failed, run: change.run, model: change.model, reason: event.reason }, applied: true } : ignored;
    case S.Switching:
      if (event.kind === E.Switched) return { state: { state: S.Requeueing, run: change.run, model: change.model, dimensions: change.dimensions }, applied: true };
      return event.kind === E.Failed ? { state: { state: S.Failed, run: change.run, model: change.model, reason: event.reason }, applied: true } : ignored;
    case S.Requeueing:
      if (event.kind === E.Requeued) return { state: { state: S.Applied, run: change.run, model: change.model, dimensions: change.dimensions, queued: event.queued }, applied: true };
      return event.kind === E.Failed ? { state: { state: S.Failed, run: change.run, model: change.model, reason: event.reason }, applied: true } : ignored;
    case S.Idle:
    case S.Applied:
    case S.Failed:
      return ignored;
    default: {
      const never: never = change;
      return never;
    }
  }
}
