import { useSyncExternalStore } from "react";

// What a person is inspecting: a skill, a tool (its schemas) or an MCP server. One value for the whole app, so any list can open the one dialog (`InspectDialog.tsx`)
// without sharing state with it. Opening another thing from inside the dialog (a server's tool) keeps what it came from, so the dialog can go back.

export type Inspected =
  | { readonly kind: "skill"; readonly name: string }
  | { readonly kind: "tool"; readonly name: string }
  | { readonly kind: "mcp"; readonly id: string };

type State = { readonly current: Inspected | null; readonly back: Inspected | null };

let state: State = { current: null, back: null };
const listeners = new Set<() => void>();

const set = (next: State): void => {
  state = next;
  listeners.forEach((notify) => notify());
};

const same = (a: Inspected | null, b: Inspected): boolean => a !== null && a.kind === b.kind && JSON.stringify(a) === JSON.stringify(b);

/** Open the dialog on `target`. From a dialog that is already open, the thing it showed is where Back goes; from a list, there is nothing to go back to. */
export function inspect(target: Inspected): void {
  const opened = state.current;
  set({ current: target, back: opened !== null && !same(opened, target) ? opened : null });
}

export function closeInspect(): void {
  set({ current: null, back: null });
}

/** Back goes to what the dialog showed before. */
export function inspectBack(): void {
  if (state.back !== null) {
    set({ current: state.back, back: null });
  }
}

export function useInspected(): State {
  return useSyncExternalStore(
    (notify) => {
      listeners.add(notify);
      return () => listeners.delete(notify);
    },
    () => state,
    () => state,
  );
}
