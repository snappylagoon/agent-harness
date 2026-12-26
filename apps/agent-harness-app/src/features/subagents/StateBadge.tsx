import { BanIcon, CheckIcon, CircleIcon, ClockIcon, ShieldAlertIcon, XIcon } from "lucide-react";
import { Spinner } from "@/components/ui/spinner";

import { Badge } from "@/components/ui/badge";
import { DelegateState as SubagentState, assertNever } from "@agent-harness/client-sdk";
import { SessionActivity } from "@agent-harness/protocol";
import { ACTIVITY_LABEL, ActivitySpinner } from "../activity/Spinners";
import { WORKING_TONE } from "../activity/Tone";
import { Mark, markOf, shownState } from "./States";
import type { AgentView } from "./States";


const TONE: Readonly<Record<SubagentState, string>> = {
  [SubagentState.Working]: "text-muted-foreground",
  [SubagentState.Blocked]: "border-amber-500/50 bg-amber-500/10 text-amber-800 dark:text-amber-300",
  [SubagentState.Done]: "text-emerald-700 dark:text-emerald-400",
  [SubagentState.Idle]: "text-muted-foreground",
  [SubagentState.Unknown]: "text-muted-foreground",
};

const FAILED = "border-destructive/40 bg-destructive/10 text-destructive";

/** A named spinner, for a row whose own words say something else (an ask, a failure). */
export function ActivityMark({ activity }: { activity: SessionActivity }) {
  return (
    <span role="img" aria-label={ACTIVITY_LABEL[activity]} title={ACTIVITY_LABEL[activity]} className="inline-flex shrink-0">
      <ActivitySpinner activity={activity} className="size-3.5" size={14} />
    </span>
  );
}

export function MarkIcon({ mark, className }: { mark: Mark; className?: string }) {
  switch (mark) {
    case Mark.Clock:
      return <ClockIcon aria-hidden className={className} />;
    case Mark.Spinner:
      return <Spinner decorative className={className} />;
    case Mark.Shield:
      return <ShieldAlertIcon aria-hidden className={className} />;
    case Mark.Check:
      return <CheckIcon aria-hidden className={className} />;
    case Mark.Dot:
      return <CircleIcon aria-hidden className={className} />;
    case Mark.Cross:
      return <XIcon aria-hidden className={className} />;
    case Mark.Ban:
      return <BanIcon aria-hidden className={className} />;
    default:
      return assertNever(mark, "mark");
  }
}

function toneOf(view: AgentView, activity: SessionActivity | undefined): string {
  if (view.state === SubagentState.Blocked) return TONE[view.state];
  if (activity === SessionActivity.Turn) return WORKING_TONE;
  if (markOf(view) === Mark.Cross) return FAILED;
  return activity === undefined ? TONE[view.state] : "text-muted-foreground";
}

export function StateBadge({ view, activity }: { view: AgentView; activity: SessionActivity | undefined }) {
  const shown = shownState(view, activity);
  const inside = activity !== undefined && shown.mark === Mark.Spinner;
  return (
    <>
      <Badge variant="outline" data-slot="subagent-state" data-state={view.state} className={toneOf(view, activity)}>
        {inside ? <ActivitySpinner activity={activity} /> : <MarkIcon mark={shown.mark} />}
        {shown.label}
      </Badge>
      {activity !== undefined && !inside ? <ActivityMark activity={activity} /> : null}
    </>
  );
}
