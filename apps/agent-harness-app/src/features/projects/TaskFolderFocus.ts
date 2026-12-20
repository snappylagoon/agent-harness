import { useEffect } from "react";

import { useClient } from "../../client/ClientProvider";


export const FOCUS_DEBOUNCE_MS = 250;

export type Timers = { set: (run: () => void, ms: number) => unknown; clear: (handle: unknown) => void };

const BROWSER_TIMERS: Timers = { set: (run, ms) => setTimeout(run, ms), clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>) };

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
