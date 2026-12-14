import { GitBranchIcon, PencilIcon, RefreshCwIcon, RotateCcwIcon } from "lucide-react";

import { isRetryable } from "../../feed/TurnStage";
import type { TurnView } from "../../feed/TurnView";
import { UiSlot } from "../../slots/Slots";
import type { SlotRegistry } from "../../slots/Slots";
import { CopyAction, FeedbackActions, MessageAction, OptionsAction, VersionCycle } from "./MessageActions";
import { MessageStop } from "./StopButton";
import type { TurnActions } from "./TurnCard";
import type { Cycles } from "./Versions";

// The actions under a message as built-ins of `chat.turn.assistant.actions` and `chat.turn.user.actions` (owner `app`). The order keeps the row as it
// was: the built-ins sit below 0, so a plugin entry (order 0 or more) comes after them, and one with a negative order goes between. Send, stop of the
// composer, approvals and errors are not here: they stay in the screen.

/** What the turn card hands its built-in actions: the turn, how it stands and what to call. */
// A delegate's result is not something the person said: nothing to copy, edit or regenerate.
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
  /** The card is on screen or close to it: what is read only for a card that is seen (the person's rating) waits for this. */
  readonly near: boolean;
};

/** Put the built-in message actions into `registry`. Returns the remover of all of them. */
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
      render: (ctx) => (ctx.row?.terminal && fromPerson(ctx.row) ? <MessageAction label="Regenerate" icon={<RefreshCwIcon />} disabled={ctx.row.busy} onClick={ctx.row.actions.onRegenerate} /> : null),
    }),
    registry.register({
      slot: assistant,
      id: "app/assistant-branch",
      order: -40,
      render: (ctx) => {
        const messageId = ctx.row?.view.answerMessageId ?? null;
        return ctx.row === undefined || messageId === null ? null : <MessageAction label="Branch from here" icon={<GitBranchIcon />} disabled={ctx.row.busy} onClick={() => ctx.row!.actions.onBranch(messageId)} />;
      },
    }),
    registry.register({ slot: assistant, id: "app/assistant-options", order: -30, render: (ctx) => (ctx.row === undefined ? null : options(ctx.row, ctx.sessionId, ctx.sessionType)) }),
    registry.register({
      slot: assistant,
      id: "app/assistant-retry",
      order: -20,
      render: (ctx) => (ctx.row?.terminal && ctx.row.isLast && isRetryable(ctx.row.view.state) ? <MessageAction label="Retry" icon={<RotateCcwIcon />} disabled={ctx.row.busy} onClick={ctx.row.actions.onRetry} /> : null),
    }),
    registry.register({ slot: assistant, id: "app/assistant-stop", order: -10, render: (ctx) => (ctx.row !== undefined && !ctx.row.terminal && ctx.row.isLast ? <MessageStop onStop={ctx.row.actions.onCancel} /> : null) }),
    registry.register({ slot: user, id: "app/user-copy", order: -40, render: (ctx) => (ctx.row === undefined || ctx.row.view.userText === "" || !fromPerson(ctx.row) ? null : <CopyAction text={ctx.row.view.userText} />) }),
    registry.register({
      slot: user,
      id: "app/user-edit",
      order: -30,
      render: (ctx) => (ctx.row?.terminal && fromPerson(ctx.row) ? <MessageAction label="Edit" icon={<PencilIcon />} disabled={ctx.row.busy} onClick={() => ctx.row!.edit(ctx.row!.view.userText)} /> : null),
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
