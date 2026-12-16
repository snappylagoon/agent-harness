import { useEffect } from "react";

import { useClient } from "../../client/ClientProvider";

// Task folder status on window focus (docs/PROJECTS.md, "Status stream"). A focus or a visible window asks the host to read git now
// (`projects.workspaces.status` with `refresh: true`), after a quiet time. The host announces a change as `task_folder.changed`; the
// one bus invalidation (`useBusInvalidation`) then refetches. This module does not subscribe to anything and does not read the answer.

/** The quiet time after the last focus before the refresh is asked. */
export const FOCUS_DEBOUNCE_MS = 250;

export type Timers = { set: (run: () => void, ms: number) => unknown; clear: (handle: unknown) => void };

const BROWSER_TIMERS: Timers = { set: (run, ms) => setTimeout(run, ms), clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>) };

/** Runs `action` once, `ms` after the last `trigger()`; a new trigger inside the time restarts it. `cancel()` drops a waiting run. */
export function createDebounce(action: () => void, ms: number = FOCUS_DEBOUNCE_MS, timers: Timers = BROWSER_TIMERS): { trigger: () => void; cancel: () => void } {
  let waiting: unknown = null;
  const cancel = (): void => {
    if (waiting !== null) {
      timers.clear(waiting);
      waiting = null;
    }
  };
  const trigger = (): void => {
    cancel();
    waiting = timers.set(() => {
      waiting = null;
      action();
    }, ms);
  };
  return { trigger, cancel };
}

/** For the open project: on window focus and on the window becoming visible, ask the host to refresh the task folder status. */
export function useTaskFolderFocusRefresh(projectId: string | null): void {
  const client = useClient();
  useEffect(() => {
    if (projectId === null) {
      return;
    }
    const debounce = createDebounce(() => {
      client.projects.workspaces.status({ projectId, refresh: true }).catch((error: unknown) => {
        console.warn(`projects.workspaces.status failed for ${projectId}`, error);
      });
    });
    const onVisibility = (): void => {
      if (document.visibilityState !== "hidden") {
        debounce.trigger();
      }
    };
    window.addEventListener("focus", debounce.trigger);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("focus", debounce.trigger);
      document.removeEventListener("visibilitychange", onVisibility);
      debounce.cancel();
    };
  }, [client, projectId]);
}
