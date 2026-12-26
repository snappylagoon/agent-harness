import type { ReactNode } from "react";
import { SessionActivity } from "@agent-harness/protocol";

import { agentIconOf } from "../layout/TabIcons";
import { ActivitySpinner } from "../activity/Spinners";
import { MarkIcon } from "../subagents/StateBadge";
import { Mark } from "../subagents/States";

const MARK_LABEL: Readonly<Record<Mark, string>> = {
  [Mark.Clock]: "Waiting", [Mark.Spinner]: "Working", [Mark.Shield]: "Needs you",
  [Mark.Check]: "Done", [Mark.Dot]: "Idle", [Mark.Cross]: "Failed", [Mark.Ban]: "Canceled",
};

export function AgentAvatar({ agentRef, mark, activity }: { readonly agentRef: string; readonly mark?: Mark | undefined; readonly activity?: SessionActivity }): ReactNode {
  const TypeIcon = agentIconOf(agentRef);
  return (
    <span data-slot="subagent-avatar" title={mark === undefined ? agentRef : `${agentRef || "Agent"}: ${MARK_LABEL[mark]}`} className="relative inline-flex size-5 shrink-0 items-center justify-center">
      <TypeIcon aria-hidden data-slot="subagent-type" className="size-4" />
      {mark === undefined ? null : <>
        <span data-slot="subagent-mark" className="absolute -right-1 -bottom-0.5 flex size-2.5 items-center justify-center rounded-full bg-background">
          {mark === Mark.Spinner ? <ActivitySpinner activity={activity ?? SessionActivity.Turn} size={12} /> : <MarkIcon mark={mark} className="size-2.5" />}
        </span>
        <span className="sr-only">{MARK_LABEL[mark]}</span>
      </>}
    </span>
  );
}
