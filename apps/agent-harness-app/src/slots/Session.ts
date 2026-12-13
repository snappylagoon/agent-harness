import { useSyncExternalStore } from "react";

// The state of this window that the plugin UI needs and that is not the host's (docs/specs/UI_PLUGINS_PLAN.md, 6.3 and 6.5): the preview toggle, safe
// mode, the crash counts of this session, the plugins turned off, and what the app could not show. Module variables with a tiny subscribe API (the
// AppState of APP_STATE_PLAN.md is not in the app yet); nothing here is stored: a new window starts clean, and `?safe=1` in the address starts safe.

/** An entry the host serves that this app is too old to read (`requires.contract` above APP_CONTRACT). */
export type NeededNewer = { readonly id: string; readonly owner: string; readonly contract: number };
/** An entry the app could not build and has no place for (unknown slot, a tool renderer with no key). */
export type SkippedEntry = { readonly id: string; readonly owner: string };

export type SessionState = {
  /** `ui_plugins.preview`: also show the entries of plugins in status `preview` in this window. */
  readonly preview: boolean;
  /** Safe mode: the host serves only the entries that are not user-installed. */
  readonly safe: boolean;
  /** Boundary crashes per owner in this session. */
  readonly crashes: Readonly<Record<string, number>>;
  /** The plugins this window turned off after repeated crashes, for the banner. */
  readonly turnedOff: readonly string[];
  readonly needsNewer: Readonly<Record<string, readonly NeededNewer[]>>;
  readonly skipped: Readonly<Record<string, readonly SkippedEntry[]>>;
};

/** What the sync loop lends the placeholders: refetch the list, and turn a plugin off. */
export type SessionActions = {
  readonly retry: () => void;
  readonly disable: (pluginId: string) => Promise<void>;
};

const startsSafe = (): boolean => {
  try {
    return new URLSearchParams(window.location.search).get("safe") === "1" || new URLSearchParams(window.location.hash.split("?")[1] ?? "").get("safe") === "1";
  } catch {
    return false;
  }
};

const initial = (): SessionState => ({ preview: false, safe: startsSafe(), crashes: {}, turnedOff: [], needsNewer: {}, skipped: {} });

let state: SessionState = initial();
let actions: SessionActions | null = null;
const listeners = new Set<() => void>();

const change = (next: Partial<SessionState>): void => {
  state = { ...state, ...next };
  for (const listener of [...listeners]) {
    listener();
  }
};

export const getSession = (): SessionState => state;
export const subscribeSession = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
export const useSession = (): SessionState => useSyncExternalStore(subscribeSession, getSession);

/** Tests: back to a fresh window (reads the address again). */
export function resetSession(): void {
  actions = null;
  change(initial());
}

export const setPreview = (preview: boolean): void => change({ preview });

export function setSafe(safe: boolean): void {
  change({ safe });
  // Leaving safe mode drops `?safe=1` from the address so a reload does not start safe again.
  if (!safe) {
    try {
      const url = new URL(window.location.href);
      if (url.searchParams.has("safe")) {
        url.searchParams.delete("safe");
        window.history.replaceState(null, "", url.toString());
      }
    } catch {
      // an address that cannot be rewritten stays as it is
    }
  }
}

/** Replace what one owner has that the app cannot show (an empty list clears it). */
export function setOwnerProblems(owner: string, needsNewer: readonly NeededNewer[], skipped: readonly SkippedEntry[]): void {
  const same = (a: readonly { readonly id: string }[], b: readonly { readonly id: string }[]): boolean => a.length === b.length && a.every((item, at) => item.id === b[at]?.id);
  if (same(state.needsNewer[owner] ?? [], needsNewer) && same(state.skipped[owner] ?? [], skipped)) {
    return;
  }
  const { [owner]: _a, ...restNewer } = state.needsNewer;
  const { [owner]: _b, ...restSkipped } = state.skipped;
  void _a;
  void _b;
  change({ needsNewer: needsNewer.length === 0 ? restNewer : { ...restNewer, [owner]: needsNewer }, skipped: skipped.length === 0 ? restSkipped : { ...restSkipped, [owner]: skipped } });
}

export const noteTurnedOff = (label: string): void => {
  if (!state.turnedOff.includes(label)) {
    change({ turnedOff: [...state.turnedOff, label] });
  }
};
export const dismissTurnedOff = (): void => change({ turnedOff: [] });

export const setCrashes = (crashes: Readonly<Record<string, number>>): void => change({ crashes });

export const setActions = (next: SessionActions | null): void => {
  actions = next;
};
export const getActions = (): SessionActions | null => actions;
