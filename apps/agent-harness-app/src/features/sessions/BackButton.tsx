import { useQuery } from "@tanstack/react-query";
import { ArrowLeftIcon } from "lucide-react";
import { useEffect } from "react";

import { Button } from "@/components/ui/button";
import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { SESSION_ROUTE } from "../../screens/sessions/paths";
import { navigate, pathFor } from "../../router/Router";
import { Tip } from "../sidebar/Tip";
import { showChatTab } from "../tabs/useChatTabs";
import { usePane } from "../layout/PaneContext";
import { BackKind, backTarget, isBackKey } from "./Back";

// The arrow at the left of a sub-agent session's title: back to the chat that started it (docs/APP.md, "Back to the parent chat"). Nothing is drawn
// for a root chat, while the parent is being read, or when it is gone.

/** Open a session's Chat tab as a screen: the way Back goes to a parent and a result card goes to its sub-agent. */
export function openSession(sessionId: string): void {
  showChatTab(sessionId);
  navigate(pathFor(SESSION_ROUTE, { id: sessionId }));
}

export function BackButton({ parentId, workspaceId, onShowChat, keys: keysOn = true }: { parentId: string | null; workspaceId: string | null; onShowChat?: () => void; keys?: boolean }) {
  const client = useClient();
  const parent = useQuery({ queryKey: keys.sessions.get(parentId ?? ""), queryFn: () => client.sessions.get({ sessionId: parentId as string }), enabled: parentId !== null, retry: false });
  // In a dock, only the focused pane answers Alt+Left.
  const paneFocused = usePane().focused;
  const listens = keysOn && paneFocused;
  const target = backTarget({ parentId, parentFound: parent.isSuccess, workspaceId });
  const go = (): void => {
    if (target === null) {
      return;
    }
    // The parent's Chat tab, in the workspace the session is a tab of or in the parent's own.
    if (target.kind === BackKind.Tab) {
      showChatTab(target.parentId);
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
