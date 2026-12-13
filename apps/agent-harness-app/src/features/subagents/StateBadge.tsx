import { BanIcon, CheckIcon, CircleIcon, ClockIcon, Loader2Icon, ShieldAlertIcon, XIcon } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { DelegateState, assertNever } from "@agent-harness/client-sdk";
import { Mark, labelOf, markOf } from "./States";
import type { AgentView } from "./States";

// The mark and the badge of a sub-agent state. A state is told by its icon and its words, never by colour alone; a running one turns
// (stopped under `prefers-reduced-motion` by the `motion-safe` prefix).

const TONE: Readonly<Record<DelegateState, string>> = {
  [DelegateState.Working]: "text-sky-700 dark:text-sky-300",
  [DelegateState.Blocked]: "border-amber-500/50 bg-amber-500/10 text-amber-800 dark:text-amber-300",
  [DelegateState.Done]: "text-emerald-700 dark:text-emerald-400",
  [DelegateState.Idle]: "text-muted-foreground",
  [DelegateState.Unknown]: "text-muted-foreground",
};

/** A failure is told apart from a plain unknown: the red badge. */
const FAILED = "border-destructive/40 bg-destructive/10 text-destructive";

export function MarkIcon({ mark, className }: { mark: Mark; className?: string }) {
  switch (mark) {
    case Mark.Clock:
      return <ClockIcon aria-hidden className={className} />;
    case Mark.Spinner:
      return <Loader2Icon aria-hidden className={`motion-safe:animate-spin ${className ?? ""}`} />;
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

export function StateBadge({ view }: { view: AgentView }) {
  return (
    <Badge variant="outline" data-slot="sub-agent-state" data-state={view.state} className={markOf(view) === Mark.Cross ? FAILED : TONE[view.state]}>
      <MarkIcon mark={markOf(view)} />
      {labelOf(view)}
    </Badge>
  );
}
