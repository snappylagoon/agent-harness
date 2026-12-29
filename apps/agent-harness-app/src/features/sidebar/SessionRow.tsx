import { FadeText } from "@/components/ui/fade-text";
import { isCouncilConversation } from "../council/CouncilBindings";
import { cn } from "cn";
import { PinIcon, ShieldQuestionIcon, UsersIcon } from "lucide-react";
import type { ReactNode } from "react";

import { SessionActivityStatus } from "../activity/Spinners";
import { ATTENTION_TEXT, AttentionState } from "../attention/Attention";
import { StateDot } from "../attention/StateDot";
import { useRowModel } from "../chat/SessionModel";
import { AiMark, AiMarkSize } from "../models/AiIcon";
import { AiIconScope } from "../models/AiIcons";
import { useFlag } from "../settings/Flags";
import type { Checkout } from "../workspaces/ProjectCheckouts";
import { RowIndicator, ownerLabel, rowTierLabel, sessionTitle } from "./Grouping";
import type { AttentionItem, SessionRow } from "./Grouping";
import { SessionRowCheckout, SessionRowTime } from "./SessionRowTail";
import { Tip } from "./Tip";
import { useWhoami } from "./Whoami";

export const ROW_MODEL_MARK_TONE = "opacity-60 grayscale transition-[opacity,filter] group-hover/session-row:opacity-100 group-hover/session-row:grayscale-0";

export function RowModelMark({ model }: { readonly model: string }) {
  return (
    <Tip label={model}>
      <span role="img" aria-label={model} className={`relative z-10 shrink-0 ${ROW_MODEL_MARK_TONE}`}>
        <AiMark name={model} modelId={model} scope={AiIconScope.Lab} size={AiMarkSize.Sm} />
      </span>
    </Tip>
  );
}

function RowDot({ blocked }: { blocked: boolean }) {
  const dock = useFlag("dockEnabled");
  return dock && blocked ? <StateDot state={AttentionState.NeedsYou} /> : null;
}

export function RowStatus({ indicator }: { indicator: RowIndicator }) {
  if (indicator === RowIndicator.None) return null;
  if (indicator !== RowIndicator.DoneUnseen) return <SessionActivityStatus activity={indicator} slot="session-status" />;
  const label = ATTENTION_TEXT.doneUnseen;
  return (
    <span data-slot="session-status" data-status={indicator} role="img" aria-label={label} title={label} className="inline-flex size-4 shrink-0 items-center justify-center">
      <StateDot state={AttentionState.DoneUnseen} />
    </span>
  );
}

export function SessionRowDetails({ row, approval = false, indicator = RowIndicator.None, tier, checkout, onHistory, branchLocked }: {
  row: SessionRow; approval?: boolean; indicator?: RowIndicator; tier?: AttentionItem; checkout?: Checkout; onHistory?: () => void; branchLocked?: boolean;
}) {
  const model = useRowModel(row);
  const owner = ownerLabel(row, useWhoami());
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
      {owner === null ? null : <span data-owner-label className="max-w-[25%] truncate text-xs opacity-70">{owner}</span>}
      <span className="flex min-w-0 flex-1 items-center gap-1.5 text-xs">
        {model === null ? null : <RowModelMark model={model} />}
        <SessionRowCheckout checkout={checkout} onHistory={onHistory} branchLocked={branchLocked} />
        {approval ? <RowDot blocked /> : null}
        <RowStatus indicator={indicator} />
        {approval ? <>
          <ShieldQuestionIcon className="size-3.5 shrink-0 text-amber-700 dark:text-amber-400" aria-hidden="true" />
          <span className="sr-only">Needs approval</span>
        </> : null}
        {tier === undefined ? null : (
          <span data-attention-tier={tier.tier} data-restored={tier.restored ? "true" : undefined} className="max-w-[40%] truncate text-xs">
            {rowTierLabel(tier)}
          </span>
        )}
      </span>
      <SessionRowTime updatedAt={row.updatedAt} />
    </span>
  );
}

export function SessionRowTitle({ row, pinned, title = sessionTitle(row), approval = false, indicator = RowIndicator.None, badge }: {
  row: SessionRow; pinned?: boolean; title?: string; approval?: boolean; indicator?: RowIndicator; badge?: ReactNode;
}) {
  const council = isCouncilConversation({ sessionType: row.sessionType ?? "", labels: row.labels });
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      {pinned && <PinIcon role="img" aria-label="Pinned session" aria-hidden={false} className="size-3.5 shrink-0" />}
      {council ? (
        <span className="shrink-0" role="img" aria-label="Council session" title="Council session">
          <UsersIcon aria-hidden className="size-3.5" />
        </span>
      ) : null}
      <FadeText className={cn("min-w-0 flex-1 text-sm", approval && "font-semibold text-foreground", indicator === RowIndicator.DoneUnseen && "font-medium text-foreground")}>{title}</FadeText>
      {badge}
    </span>
  );
}
