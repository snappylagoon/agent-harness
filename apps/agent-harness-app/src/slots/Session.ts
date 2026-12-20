import { useSyncExternalStore } from "react";


export type NeededNewer = { readonly id: string; readonly owner: string; readonly contract: number };
export type SkippedEntry = { readonly id: string; readonly owner: string };

export type SessionState = {
  readonly preview: boolean;
  readonly safe: boolean;
  readonly crashes: Readonly<Record<string, number>>;
  readonly turnedOff: readonly string[];
  readonly needsNewer: Readonly<Record<string, readonly NeededNewer[]>>;
  readonly skipped: Readonly<Record<string, readonly SkippedEntry[]>>;
};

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

export function resetSession(): void {
  actions = null;
  change(initial());
}

export const setPreview = (preview: boolean): void => change({ preview });

export function setSafe(safe: boolean): void {
  change({ safe });
  if (!safe) {
    try {
      const url = new URL(window.location.href);
      if (url.searchParams.has("safe")) {
        url.searchParams.delete("safe");
        window.history.replaceState(null, "", url.toString());
      }
    } catch {
    }
  }
}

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
