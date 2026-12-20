import { PluginDataVectorEventKind as E, PluginDataVectorState as S } from "./Names";
import type { PluginDataVectorMetric } from "./Names";

export type PluginDataVectorLifecycle =
  | { readonly state: typeof S.Empty }
  | { readonly state: typeof S.Backfilling; readonly generation: number }
  | { readonly state: typeof S.Ready; readonly generation: number }
  | { readonly state: typeof S.Migrating; readonly serving_generation: number; readonly building_generation: number }
  | { readonly state: typeof S.Failed; readonly reason: string; readonly serving_generation: number | null; readonly failed_generation: number };

export type PluginDataVectorEvent =
  | { readonly kind: typeof E.BackfillStarted; readonly generation: number }
  | { readonly kind: typeof E.BackfillCompleted; readonly generation: number }
  | { readonly kind: typeof E.ModelChanged; readonly generation: number }
  | { readonly kind: typeof E.SwapDone; readonly generation: number }
  | { readonly kind: typeof E.Failed; readonly generation: number; readonly reason: string }
  | { readonly kind: typeof E.Retry };

export type PluginDataVectorSpec = { readonly model: string; readonly dimension: number; readonly metric: PluginDataVectorMetric };

export function vectorSpecChanged(prev: Pick<PluginDataVectorSpec, "model" | "dimension">, next: Pick<PluginDataVectorSpec, "model" | "dimension">): boolean {
  return prev.model !== next.model || prev.dimension !== next.dimension;
}

export const PLUGIN_DATA_VECTOR_TRANSITIONS: Readonly<Record<S, Partial<Record<E, readonly S[]>>>> = {
  [S.Empty]: { [E.BackfillStarted]: [S.Backfilling] },
  [S.Backfilling]: { [E.BackfillCompleted]: [S.Ready], [E.ModelChanged]: [S.Backfilling], [E.Failed]: [S.Failed] },
  [S.Ready]: { [E.ModelChanged]: [S.Migrating] },
  [S.Migrating]: { [E.SwapDone]: [S.Ready], [E.ModelChanged]: [S.Migrating], [E.Failed]: [S.Failed] },
  [S.Failed]: { [E.Retry]: [S.Backfilling, S.Migrating], [E.ModelChanged]: [S.Backfilling, S.Migrating] },
};

export type PluginDataVectorTransition = { readonly state: PluginDataVectorLifecycle; readonly applied: boolean };

export function servingGeneration(state: PluginDataVectorLifecycle): number | null {
  switch (state.state) {
    case S.Empty:
    case S.Backfilling:
      return null;
    case S.Ready:
      return state.generation;
    case S.Migrating:
      return state.serving_generation;
    case S.Failed:
      return state.serving_generation;
    default: {
      const never: never = state;
      return never;
    }
  }
}

function knownGeneration(state: PluginDataVectorLifecycle): number {
  switch (state.state) {
    case S.Empty:
      return 0;
    case S.Backfilling:
    case S.Ready:
      return state.generation;
    case S.Migrating:
      return state.building_generation;
    case S.Failed:
      return state.failed_generation;
    default: {
      const never: never = state;
      return never;
    }
  }
}

export function transitionVector(state: PluginDataVectorLifecycle, event: PluginDataVectorEvent): PluginDataVectorTransition {
  const ignored = { state, applied: false };
  if (PLUGIN_DATA_VECTOR_TRANSITIONS[state.state][event.kind] === undefined) {
    return ignored;
  }
  if (event.kind !== E.Retry && event.generation < knownGeneration(state)) {
    return ignored;
  }
  const known = knownGeneration(state);
  const next = ((): PluginDataVectorLifecycle | null => {
    switch (event.kind) {
      case E.BackfillStarted:
        return { state: S.Backfilling, generation: event.generation };
      case E.BackfillCompleted:
        return state.state === S.Backfilling && event.generation === state.generation ? { state: S.Ready, generation: event.generation } : null;
      case E.ModelChanged: {
        if (event.generation <= known) {
          return null;
        }
        const serving = servingGeneration(state);
        return serving === null
          ? { state: S.Backfilling, generation: event.generation }
          : { state: S.Migrating, serving_generation: serving, building_generation: event.generation };
      }
      case E.SwapDone:
        return state.state === S.Migrating && event.generation === state.building_generation ? { state: S.Ready, generation: event.generation } : null;
      case E.Failed:
        if (state.state === S.Backfilling && event.generation === state.generation) {
          return { state: S.Failed, reason: event.reason, serving_generation: null, failed_generation: event.generation };
        }
        return state.state === S.Migrating && event.generation === state.building_generation
          ? { state: S.Failed, reason: event.reason, serving_generation: state.serving_generation, failed_generation: event.generation }
          : null;
      case E.Retry:
        if (state.state !== S.Failed) {
          return null;
        }
        return state.serving_generation === null
          ? { state: S.Backfilling, generation: state.failed_generation }
          : { state: S.Migrating, serving_generation: state.serving_generation, building_generation: state.failed_generation };
      default: {
        const never: never = event;
        return never;
      }
    }
  })();
  return next === null ? ignored : { state: next, applied: true };
}
