import { useCallback, useSyncExternalStore } from "react";

// The project the sidebar shows: its id, or none. `NO_PROJECT` (null) means no project is selected, so the sidebar lists the chats that
// belong to no project. The choice is kept in the page's local storage and shared by every component of the window.

export const NO_PROJECT = null;

export const PROJECT_KEY = "agent-harness-app.sidebar.project";

/** Where the choice is kept: the page's `localStorage`, or another store (a test's). */
export type ProjectStore = Pick<Storage, "getItem" | "setItem"> & Partial<Pick<Storage, "removeItem">>;

/** The project a person had selected last time: null for none, an empty value, or a storage that is missing or blocked (reading it can throw). */
export function loadCurrentProject(store?: ProjectStore): string | null {
  try {
    const stored = (store ?? globalThis.localStorage).getItem(PROJECT_KEY);
    return stored === null || stored.trim() === "" ? NO_PROJECT : stored;
  } catch {
    return NO_PROJECT;
  }
}

/** Remember the choice (null forgets it); it holds until the window closes when the storage cannot keep it. */
export function saveCurrentProject(id: string | null, store?: ProjectStore): void {
  try {
    const target = store ?? globalThis.localStorage;
    if (id === NO_PROJECT) {
      if (target.removeItem !== undefined) {
        target.removeItem(PROJECT_KEY);
      } else {
        target.setItem(PROJECT_KEY, "");
      }
    } else {
      target.setItem(PROJECT_KEY, id);
    }
  } catch {
    // not kept
  }
}

// The window's copy: the first read loads it, a set updates it and tells every subscriber.
let current: string | null | undefined;
const listeners = new Set<() => void>();

const snapshot = (): string | null => {
  current ??= loadCurrentProject();
  return current;
};
const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** The selected project id (null for none) and its setter, in step across the components of the window; the setter persists. */
export function useCurrentProject(): readonly [string | null, (id: string | null) => void] {
  const projectId = useSyncExternalStore(subscribe, snapshot, () => NO_PROJECT);
  const setProjectId = useCallback((id: string | null) => {
    current = id;
    saveCurrentProject(id);
    for (const listener of listeners) {
      listener();
    }
  }, []);
  return [projectId, setProjectId] as const;
}

/** Forget the window's copy so the next read loads the store again (a test that clears the storage calls it). */
export function resetCurrentProject(): void {
  current = undefined;
}

/** The two lists the sidebar switches between: Chats (the chats that belong to no project) and Projects (the current project's chats, and its agents). */
export const SidebarSegment = { Chats: "chats", Projects: "projects" } as const;
export type SidebarSegment = (typeof SidebarSegment)[keyof typeof SidebarSegment];

export const SEGMENT_LABEL: Readonly<Record<SidebarSegment, string>> = { chats: "Chats", projects: "Projects" };
export const SEGMENTS: readonly SidebarSegment[] = [SidebarSegment.Chats, SidebarSegment.Projects];

export const SEGMENT_KEY = "agent-harness-app.sidebar.segment";

/** The segment a person had open last time: `chats` when none, an unknown value, or when the storage is missing or blocked (reading it can throw). */
export function loadSegment(store?: Pick<Storage, "getItem">): SidebarSegment {
  try {
    return (store ?? globalThis.localStorage).getItem(SEGMENT_KEY) === SidebarSegment.Projects ? SidebarSegment.Projects : SidebarSegment.Chats;
  } catch {
    return SidebarSegment.Chats;
  }
}

/** Remember the choice; it holds until the window closes when the storage cannot keep it. */
export function saveSegment(segment: SidebarSegment, store?: Pick<Storage, "setItem">): void {
  try {
    (store ?? globalThis.localStorage).setItem(SEGMENT_KEY, segment);
  } catch {
    // not kept
  }
}

let currentSegment: SidebarSegment | undefined;
const segmentListeners = new Set<() => void>();
const segmentSnapshot = (): SidebarSegment => (currentSegment ??= loadSegment());
const subscribeSegment = (listener: () => void): (() => void) => {
  segmentListeners.add(listener);
  return () => void segmentListeners.delete(listener);
};

/** The open segment and its setter, in step across the components of the window; the setter persists. */
export function useSidebarSegment(): readonly [SidebarSegment, (segment: SidebarSegment) => void] {
  const segment = useSyncExternalStore(subscribeSegment, segmentSnapshot, () => SidebarSegment.Chats);
  const setSegment = useCallback((next: SidebarSegment) => {
    currentSegment = next;
    saveSegment(next);
    for (const listener of segmentListeners) {
      listener();
    }
  }, []);
  return [segment, setSegment] as const;
}

/** The project the sidebar is showing and a new chat goes into: the selected project in the Projects segment, none in the Chats segment. */
export function useSidebarProject(): string | null {
  const [segment] = useSidebarSegment();
  const [projectId] = useCurrentProject();
  return segment === SidebarSegment.Projects ? projectId : NO_PROJECT;
}

// Whether the person picked a segment with the toggle in this visit (module state, not persisted). The automatic switch of the scope never sets it.
let segmentChosen = false;

/** The person chose a segment (the toggle): the scope stops following the open session for this visit. */
export function markSegmentChosen(): void {
  segmentChosen = true;
}

export const isSegmentChosen = (): boolean => segmentChosen;

/** Forget the window's copy of the segment so the next read loads the store again, and the choice of this visit (a test that clears the storage calls it). */
export function resetSidebarSegment(): void {
  currentSegment = undefined;
  segmentChosen = false;
}
