import { FadeText } from "@/components/ui/fade-text";
import { agentDisplayName } from "@agent-harness/client-sdk";
import { isCouncilConversation } from "@agent-harness/plugin-council/Ui";
import { cn } from "cn";
import { Loader2Icon, ShieldQuestionIcon, UsersIcon } from "lucide-react";
import type { ReactNode } from "react";

import { ATTENTION_TEXT, AttentionState } from "../attention/Attention";
import { StateDot } from "../attention/StateDot";
import { useRowModel } from "../chat/SessionModel";
import { agentIconOf } from "../layout/TabIcons";
import { ModelText } from "../models/AiIcon";
import { useFlag } from "../settings/Flags";
import type { Checkout } from "../workspaces/ProjectCheckouts";
import { RowIndicator, ownerLabel, rowTierLabel, sessionTitle } from "./Grouping";
import type { AttentionItem, SessionRow } from "./Grouping";
import { SessionRowTail } from "./SessionRowTail";
import { useWhoami } from "./Whoami";

function RowDot({ blocked }: { blocked: boolean }) {
  const dock = useFlag("dockEnabled");
  return dock && blocked ? <StateDot state={AttentionState.NeedsYou} /> : null;
}

export function SessionRowDetails({ row, tier, checkout, onHistory }: { row: SessionRow; tier?: AttentionItem; checkout?: Checkout; onHistory?: () => void }) {
  const model = useRowModel(row);
  const owner = ownerLabel(row, useWhoami());
  const agent = agentDisplayName(row.agentRef);
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
      {owner === null ? null : <span data-owner-label className="max-w-[25%] truncate text-xs opacity-70">{owner}</span>}
      <span className="flex min-w-0 flex-1 items-center gap-1.5 text-xs opacity-70">
        {agent === "" ? null : <FadeText title={agent} className={model === null ? "min-w-0" : "min-w-0 max-w-[50%]"}>{agent}</FadeText>}
        {model === null ? null : <span className="min-w-0"><ModelText address={model} /></span>}
      </span>
      {tier === undefined ? null : (
        <span data-attention-tier={tier.tier} data-restored={tier.restored ? "true" : undefined} className="max-w-[25%] truncate text-xs">
          {rowTierLabel(tier)}
        </span>
      )}
      <SessionRowTail updatedAt={row.updatedAt} checkout={checkout} onHistory={onHistory} />
    </span>
  );
}

function RowStatus({ indicator }: { indicator: RowIndicator }) {
  if (indicator === RowIndicator.None) return null;
  const label = indicator === RowIndicator.Working ? ATTENTION_TEXT.working : ATTENTION_TEXT.doneUnseen;
  return (
    <span data-slot="session-status" data-status={indicator} role="img" aria-label={label} title={label} className="inline-flex size-4 shrink-0 items-center justify-center">
      {indicator === RowIndicator.Working ? (
        <Loader2Icon data-slot="session-working" aria-hidden="true" className="size-3.5 text-muted-foreground motion-safe:animate-spin" />
      ) : (
        <StateDot state={AttentionState.DoneUnseen} />
      )}
    </span>
  );
}

export function SessionRowTitle({ row, title = sessionTitle(row), approval = false, indicator = RowIndicator.None, badge }: {
  row: SessionRow; title?: string; approval?: boolean; indicator?: RowIndicator; badge?: ReactNode;
}) {
  const council = isCouncilConversation({ sessionType: row.sessionType ?? "", labels: row.labels });
  const Icon = council ? UsersIcon : agentIconOf(row.agentRef);
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      {approval ? <RowDot blocked /> : null}
      <span className="shrink-0" role={council ? "img" : undefined} aria-label={council ? "Council session" : undefined} title={council ? "Council session" : agentDisplayName(row.agentRef)}>
        <Icon aria-hidden className="size-3.5" />
      </span>
      <FadeText className={cn("min-w-0 flex-1 text-sm", approval && "font-semibold text-foreground", indicator === RowIndicator.DoneUnseen && "font-medium text-foreground")}>{title}</FadeText>
      <RowStatus indicator={indicator} />
      {badge}
      {approval ? <>
        <ShieldQuestionIcon className="size-3.5 shrink-0 text-amber-700 dark:text-amber-400" aria-hidden="true" />
        <span className="sr-only">Needs approval</span>
      </> : null}
    </span>
  );
}
