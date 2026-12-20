import { useSyncExternalStore } from "react";


export type FlagName = "traceLinks" | "dockEnabled" | "askNotices" | "composerCodemirror";

export const FLAGS: readonly { readonly name: FlagName; readonly label: string; readonly help: string; readonly fallback: boolean; readonly disabled?: true }[] = [
  { name: "traceLinks", label: "Trace links on turns", help: "A Trace link under each turn opens the trace viewer", fallback: true },
  { name: "dockEnabled", label: "Dock workspace", help: "Chats open in a dock of panes you can split, each with its own session; off returns to the single chat page", fallback: true },
  { name: "askNotices", label: "Notify when an agent needs you", help: "An OS notice, once per new ask, when this window or its pane is not in front (a click opens the session)", fallback: true },
  { name: "composerCodemirror", label: "CodeMirror message box", help: "The message box is a CodeMirror editor, and an image you add shows as a pill in the text; off returns to the plain text box", fallback: true },
];

const STORAGE_KEY = "agent-harness-app.flags";
const listeners = new Set<() => void>();
let snapshot: Readonly<Record<string, boolean>> | null = null;

function load(): Record<string, boolean> {
  try {
    const stored = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "{}") as unknown;
    return typeof stored === "object" && stored !== null ? Object.fromEntries(Object.entries(stored).filter(([, value]) => typeof value === "boolean")) : {};
  } catch {
    return {};
  }
}

function current(): Readonly<Record<string, boolean>> {
  snapshot ??= load();
  return snapshot;
}

const pinned: Partial<Record<FlagName, boolean>> = {};

export function pinFlagDefault(name: FlagName, value: boolean): void {
  pinned[name] = value;
}

export const flagValue = (name: FlagName, stored: Readonly<Record<string, boolean>> = current()): boolean => stored[name] ?? pinned[name] ?? FLAGS.find((flag) => flag.name === name)!.fallback;

export function setFlag(name: FlagName, value: boolean): void {
  snapshot = { ...current(), [name]: value };
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot));
  } catch {
  }
  listeners.forEach((listener) => listener());
}

export function resetFlags(): void {
  snapshot = null;
  listeners.forEach((listener) => listener());
}

export function useFlag(name: FlagName): boolean {
  const stored = useSyncExternalStore(
    (notify) => {
      listeners.add(notify);
      return () => listeners.delete(notify);
    },
    current,
    current,
  );
  return flagValue(name, stored);
}
