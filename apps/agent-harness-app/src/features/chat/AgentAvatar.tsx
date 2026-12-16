import { BotIcon } from "lucide-react";
import type { ReactNode } from "react";

import { agentIconOf } from "../layout/TabIcons";
import { MarkIcon } from "../subagents/StateBadge";
import { Mark } from "../subagents/States";

/** The sub-agent robot with its badges on the lower corners. Idle: its type (its role icon) alone, bottom right. Any other state: the type bottom left and the state bottom right. */
export function AgentAvatar({ agentRef, mark, failed }: { readonly agentRef: string; readonly mark: Mark; readonly failed: boolean }): ReactNode {
  const TypeIcon = agentIconOf(agentRef);
  const idle = mark === Mark.Dot;
  const badge = "absolute bottom-0 flex size-3.5 items-center justify-center rounded-full bg-background";
  return (
    <span data-slot="subagent-avatar" className="relative inline-flex size-7 shrink-0 items-start justify-center">
      <BotIcon aria-hidden className="size-5" />
      <span data-slot="subagent-type" title={agentRef === "" ? undefined : agentRef} className={`${badge} ${idle ? "right-0" : "left-0"}`}>
        <TypeIcon aria-hidden className="size-3.5" />
      </span>
      {idle ? null : (
        <span data-slot="subagent-mark" className={`${badge} right-0`}>
          <MarkIcon mark={mark} className={`size-3.5 ${failed ? "text-destructive" : ""}`} />
        </span>
      )}
    </span>
  );
}
