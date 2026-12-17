/**
 * The lifecycle of one script tool version, as one pure reducer.
 *
 * | state \ event | validated  | activated | disabled | enabled | hash_mismatch | update_started | update_validated | update_failed | deleted |
 * |---------------|------------|-----------|----------|---------|---------------|----------------|------------------|---------------|---------|
 * | draft         | validated  | -         | -        | -       | failed        | -              | -                | -             | gone    |
 * | validated     | -          | active    | disabled | -       | failed        | -              | -                | -             | gone    |
 * | active        | -          | -         | disabled | -       | failed        | pending set    | new version      | reason kept   | gone    |
 * | disabled      | -          | -         | -        | active  | failed        | -              | -                | -             | gone    |
 * | failed        | validated  | -         | -        | -       | failed        | -              | -                | -             | gone    |
 *
 * A dash is an illegal transition: the state is returned unchanged (same reference). An event for a version older than the state (or older than the
 * pending version, for an update event) is stale: also unchanged. `deleted` returns null (the tool is gone; every later event on null is ignored).
 * An update in flight keeps the previous version active and offered; only `update_validated` swaps it, and `update_failed` records the reason.
 */

export const ToolState = { draft: "draft", validated: "validated", active: "active", disabled: "disabled", failed: "failed" } as const;
export type ToolState = (typeof ToolState)[keyof typeof ToolState];

export const ToolEventKind = {
  validated: "validated",
  activated: "activated",
  disabled: "disabled",
  enabled: "enabled",
  hashMismatch: "hash_mismatch",
  updateStarted: "update_started",
  updateValidated: "update_validated",
  updateFailed: "update_failed",
  deleted: "deleted",
} as const;
export type ToolEventKind = (typeof ToolEventKind)[keyof typeof ToolEventKind];

export interface IToolPending {
  readonly version: number;
  readonly hash: string;
}

interface IToolVersion {
  readonly version: number;
  readonly hash: string;
}

export type ToolLifecycle =
  | ({ readonly kind: typeof ToolState.draft } & IToolVersion)
  | ({ readonly kind: typeof ToolState.validated } & IToolVersion)
  | ({ readonly kind: typeof ToolState.active; readonly pending: IToolPending | null; readonly updateError: string | null } & IToolVersion)
  | ({ readonly kind: typeof ToolState.disabled } & IToolVersion)
  | ({ readonly kind: typeof ToolState.failed; readonly reason: string } & IToolVersion);

export type ToolEvent =
  | { readonly kind: typeof ToolEventKind.validated; readonly version: number; readonly hash: string }
  | { readonly kind: typeof ToolEventKind.activated; readonly version: number }
  | { readonly kind: typeof ToolEventKind.disabled; readonly version: number }
  | { readonly kind: typeof ToolEventKind.enabled; readonly version: number }
  | { readonly kind: typeof ToolEventKind.hashMismatch; readonly version: number; readonly hash: string; readonly reason: string }
  | { readonly kind: typeof ToolEventKind.updateStarted; readonly version: number; readonly hash: string }
  | { readonly kind: typeof ToolEventKind.updateValidated; readonly version: number; readonly hash: string }
  | { readonly kind: typeof ToolEventKind.updateFailed; readonly version: number; readonly reason: string }
  | { readonly kind: typeof ToolEventKind.deleted; readonly version: number };

/** The state of a new tool: written, not yet validated. */
export function newTool(version: number, hash: string): ToolLifecycle {
  return { kind: ToolState.draft, version, hash };
}

const E = ToolEventKind;
const S = ToolState;

/** Which events each state accepts. The reducer reads it; a test checks that every other pair leaves the state unchanged. */
export const TRANSITIONS: Readonly<Record<ToolState, readonly ToolEventKind[]>> = {
  [S.draft]: [E.validated, E.hashMismatch, E.deleted],
  [S.validated]: [E.activated, E.disabled, E.hashMismatch, E.deleted],
  [S.active]: [E.disabled, E.hashMismatch, E.updateStarted, E.updateValidated, E.updateFailed, E.deleted],
  [S.disabled]: [E.enabled, E.hashMismatch, E.deleted],
  [S.failed]: [E.validated, E.hashMismatch, E.deleted],
};

function isStale(state: ToolLifecycle, event: ToolEvent): boolean {
  if (state.kind === S.active && state.pending !== null && (event.kind === E.updateValidated || event.kind === E.updateFailed || event.kind === E.updateStarted)) {
    return event.version < state.pending.version;
  }
  return event.version < state.version;
}

/** The next state. Unchanged (same reference) for an illegal or stale event; null after `deleted`. */
export function reduceTool(state: ToolLifecycle | null, event: ToolEvent): ToolLifecycle | null {
  if (state === null) {
    return null;
  }
  if (!TRANSITIONS[state.kind].includes(event.kind) || isStale(state, event)) {
    return state;
  }
  switch (event.kind) {
    case E.deleted:
      return null;
    case E.hashMismatch:
      return { kind: S.failed, version: event.version, hash: event.hash, reason: event.reason };
    case E.validated:
      return { kind: S.validated, version: event.version, hash: event.hash };
    default:
      break;
  }
  if (event.version !== state.version && event.kind !== E.updateStarted && event.kind !== E.updateValidated && event.kind !== E.updateFailed) {
    return state;
  }
  switch (event.kind) {
    case E.activated:
    case E.enabled:
      return { kind: S.active, version: state.version, hash: state.hash, pending: null, updateError: null };
    case E.disabled:
      return { kind: S.disabled, version: state.version, hash: state.hash };
    default:
      break;
  }
  if (state.kind !== S.active) {
    return state;
  }
  switch (event.kind) {
    case E.updateStarted:
      return event.version > state.version ? { ...state, pending: { version: event.version, hash: event.hash }, updateError: null } : state;
    case E.updateValidated:
      return state.pending !== null && state.pending.version === event.version
        ? { kind: S.active, version: event.version, hash: event.hash, pending: null, updateError: null }
        : state;
    case E.updateFailed:
      return state.pending !== null && state.pending.version === event.version ? { ...state, pending: null, updateError: event.reason } : state;
    default:
      return state;
  }
}

/** The tool can run: its active version is running (also while an update is in flight). */
export function isRunnable(state: ToolLifecycle | null): boolean {
  return state !== null && state.kind === S.active;
}

/** The tool is offered to the model. Same as runnable: an update in flight does not hide the previous version. */
export function isOffered(state: ToolLifecycle | null): boolean {
  return isRunnable(state);
}
