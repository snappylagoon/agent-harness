import { Suspense, lazy, useEffect, useRef } from "react";

import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { DelegateState, assertNever } from "@agent-harness/client-sdk";
import { WORD_SR_ONLY } from "../chat/ComposerCompact";
import { Tip } from "../sidebar/Tip";
import { closeSubAgentMenu, openSubAgentMenu, useSubAgentMenuOpen } from "./OpenStore";
import { MarkIcon } from "./StateBadge";
import { Mark, countLabel, labelOf, markOf, subAgentNoun } from "./States";
import type { AgentView } from "./States";
import { useSubAgents } from "./useSubAgents";

// The chip in the composer's footer: "2 sub-agents" with the mark of how the group stands (a turning one while any runs, a shield while one
// waits for an approval, a cross when one failed), shown only when the session has sub-agents. Archived ones are not shown here (Settings > Sessions > Archived lists them). It opens the tree (SubAgentMenu, loaded on the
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
    if (found.loaded && count === 0) {
      closeSubAgentMenu();
    }
  }, [found.loaded, count]);
  if (found.state === null) {
    return null;
  }
  // the word goes first when the column narrows (the count and the mark stay): it stays in the accessible name, and the tip says the whole text
  const name = `${countLabel(count)}, ${labelOf(found.state)}`;
  return (
    <Popover open={open} onOpenChange={(next) => { navigated.current = false; if (next) openSubAgentMenu(); else closeSubAgentMenu(); }}>
      <Tip label={name}>
        <PopoverTrigger
          render={<Button type="button" variant="ghost" size="xs" data-slot="sub-agent-chip" data-state={found.state.state} className={toneOf(found.state)} />}>
          <MarkIcon mark={markOf(found.state)} />
          <span>{count}</span>
          <span className={WORD_SR_ONLY}>{` ${subAgentNoun(count)}`}</span>
          <span className="sr-only">{`, ${labelOf(found.state)}`}</span>
        </PopoverTrigger>
      </Tip>
      <PopoverContent align="start" side="top" className="w-[28rem] max-w-[calc(100vw-2rem)]" aria-label="Sub-agents" finalFocus={() => !navigated.current}>
        <Suspense fallback={null}>
          <SubAgentMenu sessionId={sessionId} found={found} onNavigate={() => { navigated.current = true; closeSubAgentMenu(); }} />
        </Suspense>
      </PopoverContent>
    </Popover>
  );
}
