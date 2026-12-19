import type { ReactNode } from "react";

import { agentIconOf } from "../layout/TabIcons";
import { MarkIcon } from "../subagents/StateBadge";
import { Mark } from "../subagents/States";

const MARK_LABEL: Readonly<Record<Mark, string>> = {
  [Mark.Clock]: "Waiting", [Mark.Spinner]: "Working", [Mark.Shield]: "Needs you",
  [Mark.Check]: "Done", [Mark.Dot]: "Idle", [Mark.Cross]: "Failed", [Mark.Ban]: "Canceled",
};

/** One role icon, with a small state mark at its bottom right. */
export function AgentAvatar({ agentRef, mark, failed }: { readonly agentRef: string; readonly mark: Mark; readonly failed: boolean }): ReactNode {
  const TypeIcon = agentIconOf(agentRef);
  return (
    <span data-slot="subagent-avatar" title={`${agentRef || "Agent"}: ${MARK_LABEL[mark]}`} className="relative inline-flex size-5 shrink-0 items-center justify-center">
      <TypeIcon aria-hidden data-slot="subagent-type" className="size-4" />
      <span data-slot="subagent-mark" className="absolute -right-1 -bottom-0.5 flex size-2.5 items-center justify-center rounded-full bg-background">
        <MarkIcon mark={mark} className={`size-2.5 ${failed ? "text-destructive" : ""}`} />
      </span>
      <span className="sr-only">{MARK_LABEL[mark]}</span>
    </span>
  );
}
