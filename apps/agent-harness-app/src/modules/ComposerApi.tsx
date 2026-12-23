import { createContext, useCallback, useContext, useSyncExternalStore } from "react";
import type { ReactNode } from "react";

import type { ComposerSlotContext, ContextReference, SendDelivery } from "../slots/Slots";
import { fileKey, IDLE_SEND, SendKind, SendStep } from "../features/chat/SendSteps";
import type { SendStore } from "../features/chat/SendSteps";
import { NO_EDIT, reduceEdit } from "../features/chat/ComposerState";
import type { ComposerEdit, EditEvent } from "../features/chat/ComposerState";
import { stageFile } from "../features/chat/ComposerPaste";


export type ComposerHost = {
  readonly ctx: ComposerSlotContext;
  readonly projectId: string | null;
  readonly model: { readonly id: string | null; readonly label: string | null };
};

export const ComposerHostContext = createContext<ComposerHost | null>(null);

export function ComposerHostProvider({ value, children }: { value: ComposerHost; children: ReactNode }) {
  return <ComposerHostContext.Provider value={value}>{children}</ComposerHostContext.Provider>;
}

export const useComposerHost = (): ComposerHost | null => useContext(ComposerHostContext);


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

export async function sendBox(key: string, text: string, files: readonly File[], send: ComposerSlotContext["send"], references?: readonly ContextReference[], delivery?: SendDelivery): Promise<void> {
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
    await send(text, sent, references, delivery);
  } catch (error) {
    if (boxes.get(key) === entry) updateBox(key, (current) => ({
      draft: current.draft === "" ? removed : removed === "" ? current.draft : `${removed}\n\n${current.draft}`,
      files: [...sent.filter((file) => !current.files.includes(file)), ...current.files],
    }));
    throw error;
  }
}

export function resetBoxes(): void {
  boxes.clear();
  listeners.forEach((listener) => listener());
}

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export const useBox = (key: string): BoxState => useSyncExternalStore(subscribe, () => readBox(key));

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
