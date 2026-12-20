import type { ReactElement } from "react";
import { PencilIcon, RefreshCwIcon, RotateCcwIcon, SplitIcon } from "lucide-react";

import { isRetryable } from "../../feed/TurnStage";
import type { TurnView } from "../../feed/TurnView";
import { UiSlot } from "../../slots/Slots";
import type { SlotRegistry } from "../../slots/Slots";
import { CopyAction, FeedbackActions, MessageAction, OptionsAction, VersionCycle } from "./MessageActions";
import type { TurnActions } from "./TurnCard";
import type { Cycles } from "./Versions";
import { useRowBusy } from "./TurnBusy";


const fromPerson = (row: TurnRow): boolean => row.view.trigger === null && row.view.delegateResults.length === 0 && row.view.userText !== "";

export type TurnRow = {
  readonly view: TurnView;
  readonly cycles?: Cycles;
  readonly isLast: boolean;
  readonly terminal: boolean;
  readonly busy: boolean;
  readonly answerText: string;
  readonly traceTo: string | null;
  readonly contextWindow: number | null;
  readonly actions: TurnActions;
  readonly edit: (text: string) => void;
  readonly near: boolean;
};

function BusyAction({ row, sessionId, ...rest }: { row: TurnRow; sessionId: string; label: string; icon: ReactElement; onClick: () => void }) {
  return <MessageAction {...rest} disabled={useRowBusy(sessionId, row.isLast, row.busy)} />;
}

export function registerTurnActions(registry: SlotRegistry): () => void {
  const assistant = UiSlot.TurnAssistantActions;
  const user = UiSlot.TurnUserActions;
  const options = (row: TurnRow, sessionId: string, sessionType: string | null | undefined) => (
    <OptionsAction view={row.view} sessionId={sessionId} traceTo={row.traceTo} contextWindow={row.contextWindow} sessionType={sessionType} />
  );
  const removers = [
    registry.register({
      slot: assistant,
      id: "app/assistant-versions",
      order: -80,
      render: (ctx) => (ctx.row?.cycles?.answer == null ? null : <VersionCycle label="Answer" cycle={ctx.row.cycles.answer} onShow={ctx.row.actions.onShowTimeline} />),
    }),
    registry.register({ slot: assistant, id: "app/assistant-copy", order: -70, render: (ctx) => (ctx.row === undefined || ctx.row.answerText === "" ? null : <CopyAction text={ctx.row.answerText} />) }),
    registry.register({
      slot: assistant,
      id: "app/assistant-feedback",
      order: -60,
      render: (ctx) => (ctx.row?.terminal && ctx.row.view.answerMessageId !== null ? <FeedbackActions sessionId={ctx.sessionId} turnId={ctx.row.view.turnId} messageId={ctx.row.view.answerMessageId} enabled={ctx.row.near} /> : null),
    }),
    registry.register({
      slot: assistant,
      id: "app/assistant-regenerate",
      order: -50,
      render: (ctx) => (ctx.row?.terminal && fromPerson(ctx.row) ? <BusyAction row={ctx.row} sessionId={ctx.sessionId} label="Regenerate" icon={<RefreshCwIcon />} onClick={ctx.row.actions.onRegenerate} /> : null),
    }),
    registry.register({
      slot: assistant,
      id: "app/assistant-branch",
      order: -40,
      render: (ctx) => {
        const messageId = ctx.row?.view.answerMessageId ?? null;
        return ctx.row === undefined || messageId === null ? null : <BusyAction row={ctx.row} sessionId={ctx.sessionId} label="Branch from here" icon={<SplitIcon />} onClick={() => ctx.row!.actions.onBranch(messageId)} />;
      },
    }),
    registry.register({ slot: assistant, id: "app/assistant-options", order: -30, render: (ctx) => (ctx.row === undefined ? null : options(ctx.row, ctx.sessionId, ctx.sessionType)) }),
    registry.register({
      slot: assistant,
      id: "app/assistant-retry",
      order: -20,
      render: (ctx) => (ctx.row?.terminal && ctx.row.isLast && isRetryable(ctx.row.view.state) ? <MessageAction label="Retry" icon={<RotateCcwIcon />} disabled={ctx.row.busy} onClick={ctx.row.actions.onRetry} /> : null),
    }),
    registry.register({ slot: user, id: "app/user-copy", order: -40, render: (ctx) => (ctx.row === undefined || ctx.row.view.userText === "" || !fromPerson(ctx.row) ? null : <CopyAction text={ctx.row.view.userText} />) }),
    registry.register({
      slot: user,
      id: "app/user-edit",
      order: -30,
      render: (ctx) => (ctx.row?.terminal && fromPerson(ctx.row) ? <BusyAction row={ctx.row} sessionId={ctx.sessionId} label="Edit" icon={<PencilIcon />} onClick={() => ctx.row!.edit(ctx.row!.view.userText)} /> : null),
    }),
    registry.register({ slot: user, id: "app/user-options", order: -20, render: (ctx) => (ctx.row === undefined ? null : options(ctx.row, ctx.sessionId, ctx.sessionType)) }),
    registry.register({
      slot: user,
      id: "app/user-versions",
      order: -10,
      render: (ctx) => (ctx.row?.cycles?.user == null ? null : <VersionCycle label="Message" cycle={ctx.row.cycles.user} onShow={ctx.row.actions.onShowTimeline} />),
    }),
  ];
  return () => removers.forEach((remove) => remove());
}
