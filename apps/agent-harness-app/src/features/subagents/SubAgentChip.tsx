import { Suspense, lazy, useEffect, useRef } from "react";

import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { DelegateState as SubagentState, assertNever } from "@agent-harness/client-sdk";
import { SessionActivity } from "@agent-harness/protocol";
import { ACTIVITY_LABEL, ActivitySpinner } from "../activity/Spinners";
import { useSessionActivity } from "../activity/useActivity";
import { WhilePaneVisible } from "../layout/PaneGeometry";
import { Tip } from "../sidebar/Tip";
import { closeSubAgentMenu, openSubAgentMenu, useSubAgentMenuOpen } from "./OpenStore";
import { MarkIcon } from "./StateBadge";
import { Mark, countLabel, markOf, shownState, subAgentNoun } from "./States";
import type { AgentView } from "./States";
import { useChildSubagents } from "./useChildSubagents";


const SubAgentMenu = lazy(() => import("./SubAgentMenu"));

function toneOf(view: AgentView): string {
  switch (view.state) {
    case SubagentState.Working:
      return "text-muted-foreground";
    case SubagentState.Blocked:
      return "text-amber-900 dark:text-amber-300";
    case SubagentState.Done:
    case SubagentState.Idle:
      return "text-muted-foreground";
    case SubagentState.Unknown:
      return markOf(view) === Mark.Cross ? "text-destructive" : "text-muted-foreground";
    default:
      return assertNever(view.state, "agent state");
  }
}

export function SubAgentChip({ sessionId }: { sessionId: string }) {
  const found = useChildSubagents(sessionId);
  const activity = useSessionActivity();
  const open = useSubAgentMenuOpen(sessionId);
  const count = found.children.length;
  const navigated = useRef(false);
  useEffect(() => {
    if (found.loaded && count === 0) {
      closeSubAgentMenu(sessionId);
    }
  }, [found.loaded, count, sessionId]);
  if (found.state === null) {
    return null;
  }
  const groupActivity = found.children.some((child) => activity.has(child.id)) ? SessionActivity.Background : undefined;
  const shown = shownState(found.state, groupActivity);
  const status = groupActivity !== undefined && shown.mark !== Mark.Spinner ? `${shown.label}, ${ACTIVITY_LABEL[groupActivity]}` : shown.label;
  const name = `${countLabel(count)}, ${status}`;
  return (
    <WhilePaneVisible>
    <Popover open={open} onOpenChange={(next) => { navigated.current = false; if (next) openSubAgentMenu(sessionId); else closeSubAgentMenu(sessionId); }}>
      <Tip label={name}>
        <PopoverTrigger
          render={<Button type="button" variant="ghost" size="xs" data-slot="subagent-chip" aria-label={name} data-state={found.state.state} className={`h-(--chrome-control-height) shrink-0 ${toneOf(found.state)}`} />}>
          {shown.mark === Mark.Spinner ? null : <MarkIcon mark={shown.mark} />}
          {groupActivity === undefined ? null : <ActivitySpinner activity={groupActivity} className="size-3.5" size={14} />}
          <span>{count}</span>
          <span>{` ${subAgentNoun(count)}`}</span>
        </PopoverTrigger>
      </Tip>
      <PopoverContent align="end" side="top" className="w-[28rem] max-w-[calc(100vw-2rem)]" aria-label="Subagents" finalFocus={() => !navigated.current}>
        <Suspense fallback={null}>
          <SubAgentMenu sessionId={sessionId} found={found} onNavigate={() => { navigated.current = true; closeSubAgentMenu(sessionId); }} />
        </Suspense>
      </PopoverContent>
    </Popover>
    </WhilePaneVisible>
  );
}
