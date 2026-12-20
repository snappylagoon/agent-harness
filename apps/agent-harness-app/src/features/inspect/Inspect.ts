import { useSyncExternalStore } from "react";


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

export function inspect(target: Inspected): void {
  const opened = state.current;
  set({ current: target, back: opened !== null && !same(opened, target) ? opened : null });
}

export function closeInspect(): void {
  set({ current: null, back: null });
}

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
