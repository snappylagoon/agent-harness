import { PluginDataEventKind as E, PluginDataState as S } from "./Names";

/** Collection lifecycle: one state, state-specific data in its member. */
export type PluginDataLifecycle =
  | { readonly state: typeof S.Declared; readonly version: number }
  | { readonly state: typeof S.Migrating; readonly from_version: number; readonly to_version: number }
  | { readonly state: typeof S.Active; readonly version: number }
  | { readonly state: typeof S.Disabled; readonly version: number }
  | { readonly state: typeof S.Removing; readonly version: number }
  | { readonly state: typeof S.Removed }
  | { readonly state: typeof S.Failed; readonly reason: string; readonly serving_version: number; readonly failed_version: number };

export type PluginDataLifecycleEvent =
  | { readonly kind: typeof E.Declare; readonly version: number }
  | { readonly kind: typeof E.MigrationStarted; readonly to_version: number }
  | { readonly kind: typeof E.MigrationSucceeded; readonly version: number }
  | { readonly kind: typeof E.MigrationFailed; readonly version: number; readonly reason: string }
  | { readonly kind: typeof E.Disable }
  | { readonly kind: typeof E.Enable }
  | { readonly kind: typeof E.RemoveRequested }
  | { readonly kind: typeof E.RemoveCompleted };

/** Legal edges: state -> event kinds that apply in it. Data, used by the test and the docs. */
export const PLUGIN_DATA_TRANSITIONS: Readonly<Record<S, Partial<Record<E, S>>>> = {
  [S.Declared]: { [E.MigrationStarted]: S.Migrating, [E.RemoveRequested]: S.Removing },
  [S.Migrating]: { [E.MigrationSucceeded]: S.Active, [E.MigrationFailed]: S.Failed, [E.RemoveRequested]: S.Removing },
  [S.Active]: { [E.MigrationStarted]: S.Migrating, [E.Disable]: S.Disabled, [E.RemoveRequested]: S.Removing },
  [S.Disabled]: { [E.Enable]: S.Active, [E.RemoveRequested]: S.Removing },
  [S.Removing]: { [E.RemoveCompleted]: S.Removed },
  [S.Removed]: { [E.Declare]: S.Declared },
  [S.Failed]: { [E.MigrationStarted]: S.Migrating, [E.RemoveRequested]: S.Removing },
};

export type PluginDataTransition = { readonly state: PluginDataLifecycle; readonly applied: boolean };

/** The version the state serves now (or null when it serves none). */
export function servingVersion(state: PluginDataLifecycle): number | null {
  switch (state.state) {
    case S.Declared:
      return null;
    case S.Migrating:
      return state.from_version;
    case S.Active:
    case S.Disabled:
    case S.Removing:
      return state.version;
    case S.Removed:
      return null;
    case S.Failed:
      return state.serving_version;
    default: {
      const never: never = state;
      return never;
    }
  }
}

/** The highest version the state knows about: an event for an older schema version is stale. */
function knownVersion(state: PluginDataLifecycle): number {
  switch (state.state) {
    case S.Migrating:
      return state.to_version;
    case S.Failed:
      return state.failed_version;
    case S.Removed:
      return 0;
    default:
      return servingVersion(state) ?? 0;
  }
}

function eventVersion(event: PluginDataLifecycleEvent): number | null {
  switch (event.kind) {
    case E.Declare:
    case E.MigrationSucceeded:
    case E.MigrationFailed:
      return event.version;
    case E.MigrationStarted:
      return event.to_version;
    default:
      return null;
  }
}

/** Pure reducer. A stale or illegal event returns the same state object with `applied: false`. */
export function transitionCollection(state: PluginDataLifecycle, event: PluginDataLifecycleEvent): PluginDataTransition {
  const ignored = { state, applied: false };
  if (PLUGIN_DATA_TRANSITIONS[state.state][event.kind] === undefined) {
    return ignored;
  }
  const version = eventVersion(event);
  if (version !== null && event.kind !== E.Declare && version < knownVersion(state)) {
    return ignored;
  }
  const next = ((): PluginDataLifecycle | null => {
    switch (event.kind) {
      case E.Declare:
        return { state: S.Declared, version: event.version };
      case E.MigrationStarted: {
        const from = servingVersion(state);
        return { state: S.Migrating, from_version: from ?? 0, to_version: event.to_version };
      }
      case E.MigrationSucceeded:
        return state.state === S.Migrating && event.version === state.to_version ? { state: S.Active, version: event.version } : null;
      case E.MigrationFailed:
        return state.state === S.Migrating && event.version === state.to_version
          ? { state: S.Failed, reason: event.reason, serving_version: state.from_version, failed_version: event.version }
          : null;
      case E.Disable:
        return state.state === S.Active ? { state: S.Disabled, version: state.version } : null;
      case E.Enable:
        return state.state === S.Disabled ? { state: S.Active, version: state.version } : null;
      case E.RemoveRequested:
        return { state: S.Removing, version: servingVersion(state) ?? 0 };
      case E.RemoveCompleted:
        return { state: S.Removed };
      default: {
        const never: never = event;
        return never;
      }
    }
  })();
  return next === null ? ignored : { state: next, applied: true };
}
