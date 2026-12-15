import { ArchiveIcon } from "lucide-react";
import { Suspense, lazy, useEffect, useRef } from "react";

import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { DelegateState, assertNever } from "@agent-harness/client-sdk";
import { closeSubAgentMenu, openSubAgentMenu, useSubAgentMenuOpen } from "./OpenStore";
import { MarkIcon } from "./StateBadge";
import { Mark, countLabel, labelOf, markOf } from "./States";
import type { AgentView } from "./States";
import { useSubAgents } from "./useSubAgents";

// The chip in the composer's footer: "2 sub-agents" with the mark of how the group stands (a turning one while any runs, a shield while one
// waits for an approval, a cross when one failed), shown only when the session has sub-agents. It opens the tree (SubAgentMenu, loaded on the
// first open). Its open state is the store's (OpenStore.ts), so the `/delegates` command can open it.

const SubAgentMenu = lazy(() => import("./SubAgentMenu"));

function toneOf(view: AgentView): string {
  switch (view.state) {
    case DelegateState.Working:
      return "text-sky-700 dark:text-sky-300";
    case DelegateState.Blocked:
      return "text-amber-900 dark:text-amber-300";
    case DelegateState.Done:
    case DelegateState.Idle:
      return "text-muted-foreground";
    case DelegateState.Unknown:
      return markOf(view) === Mark.Cross ? "text-destructive" : "text-muted-foreground";
    default:
      return assertNever(view.state, "agent state");
  }
}

export function SubAgentChip({ sessionId }: { sessionId: string }) {
  const found = useSubAgents(sessionId);
  const open = useSubAgentMenuOpen();
  const count = found.children.length;
  // opening a sub-agent leaves this chat: the menu closing must not hand focus back to this chip, whose pane would take the dock's focus back from the sub-agent just opened
  const left = useRef(false);
  const leave = (): void => { left.current = true; closeSubAgentMenu(); };
  // With none, the chip is not there: forget a request to open it, so the first sub-agent does not arrive with the menu open.
  useEffect(() => {
    if (found.loaded && count === 0 && found.archived.length === 0) {
      closeSubAgentMenu();
    }
  }, [found.loaded, count, found.archived.length]);
  if (found.state === null && found.archived.length === 0) {
    return null;
  }
  return (
    <Popover open={open} onOpenChange={(next) => (next ? openSubAgentMenu() : closeSubAgentMenu())}>
      <PopoverTrigger
        render={<Button type="button" variant="ghost" size="xs" data-slot="sub-agent-chip" data-state={found.state?.state ?? "archived"} className={found.state === null ? "text-muted-foreground" : toneOf(found.state)} />}>
        {found.state === null ? <ArchiveIcon /> : <MarkIcon mark={markOf(found.state)} />}
        {found.state === null ? `Archived (${found.archived.length})` : countLabel(count)}
        {found.state === null ? null : <span className="sr-only">{`, ${labelOf(found.state)}`}</span>}
      </PopoverTrigger>
      <PopoverContent align="start" side="top" className="w-[28rem] max-w-[calc(100vw-2rem)]" aria-label="Sub-agents" finalFocus={() => { const moved = left.current; left.current = false; return !moved; }}>
        <Suspense fallback={null}>
          <SubAgentMenu sessionId={sessionId} found={found} onNavigate={leave} />
        </Suspense>
      </PopoverContent>
    </Popover>
  );
}
