import { createContext, useCallback, useContext, useSyncExternalStore } from "react";
import type { ReactNode } from "react";

import type { ComposerSlotContext } from "../slots/Slots";

// The host side of `api.composer` and `api.chat` (contract 6, docs/specs/UI_PLUGINS_PLAN.md P8.1). The draft and the attachments live HERE, keyed by
// session, outside the plugin: they survive the plugin being disabled or crashing. `ReplaceableComposer` provides the slot's context; `ModuleEntry`
// reads it. Nothing here can answer an approval or a question: those stay with the built-in surface (app/approval).

/** What the replaceable composer knows besides the slot context: the model and the project, read only. */
export type ComposerHost = {
  readonly ctx: ComposerSlotContext;
  readonly projectId: string | null;
  readonly model: { readonly id: string | null; readonly label: string | null };
};

export const ComposerHostContext = createContext<ComposerHost | null>(null);

export function ComposerHostProvider({ value, children }: { value: ComposerHost; children: ReactNode }) {
  return <ComposerHostContext.Provider value={value}>{children}</ComposerHostContext.Provider>;
}

/** The composer's host, or null outside the replaceable composer. */
export const useComposerHost = (): ComposerHost | null => useContext(ComposerHostContext);

// ── the host-owned box state ────────────────────────────────────────────────────

export type BoxState = { readonly draft: string; readonly files: readonly File[] };
const EMPTY: BoxState = { draft: "", files: [] };
const NEW_SESSION = "new";

const boxes = new Map<string, BoxState>();
const listeners = new Set<() => void>();

export const boxKey = (sessionId: string | undefined): string => sessionId ?? NEW_SESSION;
export const readBox = (key: string): BoxState => boxes.get(key) ?? EMPTY;

export function writeBox(key: string, next: BoxState): void {
  boxes.set(key, next);
  listeners.forEach((listener) => listener());
}

/** Forget every box (the tests start from none). */
export function resetBoxes(): void {
  boxes.clear();
  listeners.forEach((listener) => listener());
}

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** The box of a session, re-read when it changes. */
export const useBox = (key: string): BoxState => useSyncExternalStore(subscribe, () => readBox(key));

/** The host's file picker: resolves with what was picked (nothing when the person cancels). */
export function pickFiles(): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    input.addEventListener("change", () => resolve(Array.from(input.files ?? [])));
    input.addEventListener("cancel", () => resolve([]));
    input.click();
  });
}
