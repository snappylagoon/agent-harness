// The person's computer preferences (Settings > Computer). App-only, kept in the browser storage of this window like the voice preferences:
// storage can be missing or hold junk, so every read is guarded and the defaults apply.
import { useSyncExternalStore } from "react";

export interface ComputerPrefs {
  /** The person lets the model see screenshots of the granted window. Off until the person turns it on; without it the model gets the manifest only. */
  readonly screenshotsToModel: boolean;
}
export const DEFAULT_COMPUTER_PREFS: ComputerPrefs = { screenshotsToModel: false };
export const COMPUTER_PREFS_KEY = "agent-harness-app.computer";

/** The part of `Storage` this module uses; tests pass their own. */
export interface ComputerPrefsStore { getItem(key: string): string | null; setItem(key: string, value: string): void }

export function parseComputerPrefs(raw: string | null): ComputerPrefs {
  try {
    const stored: unknown = raw === null ? null : JSON.parse(raw);
    if (typeof stored !== "object" || stored === null) return DEFAULT_COMPUTER_PREFS;
    const { screenshotsToModel } = stored as Record<string, unknown>;
    return { screenshotsToModel: typeof screenshotsToModel === "boolean" ? screenshotsToModel : DEFAULT_COMPUTER_PREFS.screenshotsToModel };
  } catch {
    return DEFAULT_COMPUTER_PREFS;
  }
}

function browserStore(): ComputerPrefsStore | null {
  try { return typeof window === "undefined" ? null : window.localStorage; } catch { return null; }
}

export function readComputerPrefs(store: ComputerPrefsStore | null = browserStore()): ComputerPrefs {
  try { return parseComputerPrefs(store?.getItem(COMPUTER_PREFS_KEY) ?? null); } catch { return DEFAULT_COMPUTER_PREFS; }
}

const listeners = new Set<() => void>();
let snapshot: ComputerPrefs | null = null;
const current = (): ComputerPrefs => (snapshot ??= readComputerPrefs());

/** Change some preferences and keep them. A store that refuses leaves the choice for this window only. */
export function setComputerPrefs(change: Partial<ComputerPrefs>, store: ComputerPrefsStore | null = browserStore()): ComputerPrefs {
  snapshot = parseComputerPrefs(JSON.stringify({ ...current(), ...change }));
  try { store?.setItem(COMPUTER_PREFS_KEY, JSON.stringify(snapshot)); } catch { /* not stored: holds until the window closes */ }
  listeners.forEach((listener) => listener());
  return snapshot;
}

/** Forget what is in memory (the tests, which swap the storage under it). */
export function resetComputerPrefs(): void {
  snapshot = null;
  listeners.forEach((listener) => listener());
}

export const currentComputerPrefs = current;

/** Listen to changes of the preferences. The answer stops listening. */
export function subscribeComputerPrefs(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useComputerPrefs(): ComputerPrefs {
  return useSyncExternalStore((notify) => { listeners.add(notify); return () => listeners.delete(notify); }, current, current);
}
