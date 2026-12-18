import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";

import { useClient } from "../../client/ClientProvider";
import { useSidebarProject } from "../../features/sidebar/CurrentProject";
import { NEW_SESSION_CONTROL, warmNewSession } from "./Warmup";

/** The new-session landing is warmed at app start (when the browser is idle) and again on hover or keyboard focus of any "New session" control, in the scope the sidebar shows. Renders nothing. */
export function NewSessionWarmup() {
  const client = useClient();
  const queries = useQueryClient();
  const project = useSidebarProject();
  useEffect(() => {
    const warm = (): void => warmNewSession(client, queries, project);
    const idle = window.requestIdleCallback;
    const handle = idle === undefined ? window.setTimeout(warm, 800) : idle(warm, { timeout: 2_000 });
    const onTouch = (event: Event): void => {
      if (event.target instanceof Element && event.target.closest(NEW_SESSION_CONTROL) !== null) warm();
    };
    document.addEventListener("pointerover", onTouch);
    document.addEventListener("focusin", onTouch);
    return () => {
      if (idle === undefined) window.clearTimeout(handle); else window.cancelIdleCallback(handle);
      document.removeEventListener("pointerover", onTouch);
      document.removeEventListener("focusin", onTouch);
    };
  }, [client, queries, project]);
  return null;
}
