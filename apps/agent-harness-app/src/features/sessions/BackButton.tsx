import { useQuery } from "@tanstack/react-query";
import { ArrowLeftIcon } from "lucide-react";
import { useEffect } from "react";

import { Button } from "@/components/ui/button";
import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { navigate, pathFor } from "../../router/Router";
import { SESSION_ROUTE } from "../../screens/sessions/paths";
import { openSubAgentOnDock } from "../layout/useDockKeys";
import { usePane } from "../layout/PaneContext";
import { Tip } from "../sidebar/Tip";
import { BackKind, backTarget, isBackKey } from "./Back";


export function openSession(sessionId: string): void {
  navigate(pathFor(SESSION_ROUTE, { id: sessionId }));
}

export function BackButton({ parentId, workspaceId, onShowChat, keys: keysOn = true }: { parentId: string | null; workspaceId: string | null; onShowChat?: () => void; keys?: boolean }) {
  const client = useClient();
  const parent = useQuery({ queryKey: keys.sessions.get(parentId ?? ""), queryFn: () => client.sessions.get({ sessionId: parentId as string }), enabled: parentId !== null, retry: false });
  const paneFocused = usePane().focused;
  const listens = keysOn && paneFocused;
  const target = backTarget({ parentId, parentFound: parent.isSuccess, workspaceId });
  const go = (): void => {
    if (target === null) {
      return;
    }
    if (target.kind === BackKind.Tab) {
      openSubAgentOnDock(target.parentId);
      onShowChat?.();
    } else {
      openSession(target.parentId);
    }
  };
  useEffect(() => {
    if (target === null || !listens) {
      return undefined;
    }
    const onKey = (event: KeyboardEvent): void => {
      if (isBackKey(event)) {
        event.preventDefault();
        go();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target?.kind, target?.parentId, listens]);
  if (target === null) {
    return null;
  }
  const label = `Back to ${parent.data?.session.title ?? "Untitled session"}`;
  return (
    <Tip label={`${label} (Alt+Left)`} side="bottom">
      <Button variant="ghost" size="icon-sm" className="size-(--chrome-control-height)" aria-label={label} onClick={go}>
        <ArrowLeftIcon />
      </Button>
    </Tip>
  );
}
