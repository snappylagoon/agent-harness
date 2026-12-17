import { createContext, useCallback, useContext, useSyncExternalStore } from "react";
import type { ReactNode } from "react";

import type { ComposerSlotContext, ContextReference } from "../slots/Slots";
import { fileKey, IDLE_SEND, SendKind, SendStep } from "../features/chat/SendSteps";
import type { SendStore } from "../features/chat/SendSteps";
import { NO_EDIT, reduceEdit } from "../features/chat/ComposerState";
import type { ComposerEdit, EditEvent } from "../features/chat/ComposerState";
import { stageFile } from "../features/chat/ComposerPaste";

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

export type ComposerStash = { readonly text: string; readonly files: readonly File[] };
type BoxEntry = { box: BoxState; readonly send: SendStore; edit: ComposerEdit<ComposerStash> };
const boxes = new Map<string, BoxEntry>();
const listeners = new Set<() => void>();

export const boxKey = (sessionId: string | undefined): string => sessionId ?? NEW_SESSION;
export const readBox = (key: string): BoxState => boxes.get(key)?.box ?? EMPTY;

function entryFor(key: string): BoxEntry {
  let entry = boxes.get(key);
  if (entry === undefined) { entry = { box: EMPTY, send: { current: IDLE_SEND, changed: () => listeners.forEach((listener) => listener()) }, edit: NO_EDIT }; boxes.set(key, entry); }
  return entry;
}

/** The existing send machine belongs to the box, surviving route/remount/plugin changes. */
export const boxSendStore = (key: string): SendStore => entryFor(key).send;
export const boxLifetime = (key: string): object => entryFor(key);
export const sameBox = (key: string, lifetime: object): boolean => boxes.get(key) === lifetime;
export const readBoxEdit = (key: string): ComposerEdit<ComposerStash> => boxes.get(key)?.edit ?? NO_EDIT;
export function updateBoxEdit(key: string, event: EditEvent<ComposerStash>): void {
  const entry = entryFor(key);
  entry.edit = reduceEdit(entry.edit, event);
  listeners.forEach((listener) => listener());
}
export const useBoxEdit = (key: string): ComposerEdit<ComposerStash> => useSyncExternalStore(subscribe, () => readBoxEdit(key));
export const useBoxSend = (key: string) => useSyncExternalStore(subscribe, () => boxes.get(key)?.send.current ?? IDLE_SEND);

export function writeBox(key: string, next: BoxState): void {
  const seen = new Set<File>();
  const files = next.files.map((file) => { if (seen.has(file)) return stageFile(file); seen.add(file); return file; });
  entryFor(key).box = files.some((file, index) => file !== next.files[index]) ? { ...next, files } : next;
  listeners.forEach((listener) => listener());
}

export function updateBox(key: string, change: (box: BoxState) => BoxState): void {
  writeBox(key, change(readBox(key)));
}

/** Clear only the captured payload; a rejected send merges back into its original box, never over a newer draft. */
export async function sendBox(key: string, text: string, files: readonly File[], send: ComposerSlotContext["send"], references?: readonly ContextReference[]): Promise<void> {
  const entry = entryFor(key);
  if ([SendKind.Creating, SendKind.Attaching, SendKind.Starting].some((kind) => kind === entry.send.current.kind)) throw new Error("This draft already has a send in flight.");
  const captured = entry.box;
  const previous = entry.send.current;
  const retryStart = previous.kind === SendKind.Uncertain && previous.step === SendStep.Start;
  const message = previous.kind === SendKind.Idle ? undefined : previous.message;
  const original = typeof message === "string" ? message : message?.content.flatMap((part) => part.kind === "text" ? [part.text] : []).join("") ?? "";
  const sent = retryStart ? files.filter((file) => previous.kind === SendKind.Uncertain && previous.receipts?.[fileKey(file)] !== undefined) : files;
  const remaining = retryStart && captured.draft.trim() !== original ? captured.draft : "";
  const removed = remaining === "" ? captured.draft : "";
  writeBox(key, { draft: remaining, files: captured.files.filter((file) => !sent.includes(file)) });
  try {
    await send(text, sent, references);
  } catch (error) {
    if (boxes.get(key) === entry) updateBox(key, (current) => ({
      draft: current.draft === "" ? removed : removed === "" ? current.draft : `${removed}\n\n${current.draft}`,
      files: [...sent.filter((file) => !current.files.includes(file)), ...current.files],
    }));
    throw error;
  }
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
