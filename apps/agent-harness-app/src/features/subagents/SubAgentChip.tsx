import { ArchiveIcon } from "lucide-react";
import { Suspense, lazy, useEffect, useRef } from "react";

import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { DelegateState, assertNever } from "@agent-harness/client-sdk";
import { LABEL_HIDDEN, LabelTier } from "../chat/ComposerCompact";
import { Tip } from "../sidebar/Tip";
import { navigate } from "../../router/Router";
import { ARCHIVED_SESSIONS_ADDRESS } from "../settings/SessionsView";
import { closeSubAgentMenu, openSubAgentMenu, useSubAgentMenuOpen } from "./OpenStore";
import { MarkIcon } from "./StateBadge";
import { Mark, countLabel, labelOf, markOf } from "./States";
import type { AgentView } from "./States";
import { useSubAgents } from "./useSubAgents";

// The chip in the composer's footer: "2 sub-agents" with the mark of how the group stands (a turning one while any runs, a shield while one
// waits for an approval, a cross when one failed), shown only when the session has sub-agents. When only archived ones remain it reads "Archived (n)" and opens Settings > Sessions > Archived, where they are restored or deleted. It opens the tree (SubAgentMenu, loaded on the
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
  // A row or a badge that navigates closes the menu: the page it opens owns the focus (a pane the chip is not in), so the popover must not give it back to the chip, which would refocus this pane and take the tab over.
  const navigated = useRef(false);
  // With none, the chip is not there: forget a request to open it, so the first sub-agent does not arrive with the menu open.
  useEffect(() => {
    if (found.loaded && count === 0 && found.archived.length === 0) {
      closeSubAgentMenu();
    }
  }, [found.loaded, count, found.archived.length]);
  if (found.state === null && found.archived.length === 0) {
    return null;
  }
  if (found.state === null) {
    const archivedLabel = `Archived (${found.archived.length})`;
    return (
      <Tip label={archivedLabel}>
        <Button type="button" variant="ghost" size="xs" aria-label={archivedLabel} data-slot="sub-agent-chip" data-state="archived" className="text-muted-foreground" onClick={() => navigate(ARCHIVED_SESSIONS_ADDRESS)}>
          <ArchiveIcon />
          <span className={LABEL_HIDDEN[LabelTier.Secondary]}>{archivedLabel}</span>
        </Button>
      </Tip>
    );
  }
  return (
    <Popover open={open} onOpenChange={(next) => { navigated.current = false; if (next) openSubAgentMenu(); else closeSubAgentMenu(); }}>
      <PopoverTrigger
        render={<Button type="button" variant="ghost" size="xs" data-slot="sub-agent-chip" data-state={found.state.state} className={toneOf(found.state)} />}>
        <MarkIcon mark={markOf(found.state)} />
        {countLabel(count)}
        <span className="sr-only">{`, ${labelOf(found.state)}`}</span>
      </PopoverTrigger>
      <PopoverContent align="start" side="top" className="w-[28rem] max-w-[calc(100vw-2rem)]" aria-label="Sub-agents" finalFocus={() => !navigated.current}>
        <Suspense fallback={null}>
          <SubAgentMenu sessionId={sessionId} found={found} onNavigate={() => { navigated.current = true; closeSubAgentMenu(); }} />
        </Suspense>
      </PopoverContent>
    </Popover>
  );
}
