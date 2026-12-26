import { memo, useEffect, useState } from "react";
import type { ReactNode } from "react";
import type { CouncilRun } from "@agent-harness/plugin-council/Ui";
import { COUNCIL_SESSION_TYPE } from "@agent-harness/plugin-council/Ui";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { TurnStage, badgeOf, isTerminal } from "../../feed/TurnStage";
import { finalTextOf, workOf } from "../../feed/TurnWork";
import type { TurnView } from "../../feed/TurnView";
import { TooltipGroup } from "../sidebar/Tip";
import { RevealActions } from "./MessageReveal";
import { MessageStop } from "./StopButton";
import { Slot } from "../../slots/Slot";
import { UiSlot } from "../../slots/Slots";
import type { Cycles } from "./Versions";
import { TurnSeparators, isAfterSeparator, isDuringSeparator } from "./Separators";
import { TurnMessages } from "./TurnMessages";
import { AgentBlockKind, parseAgentBlock } from "./AgentBlocks";
import { TurnChip } from "../changes/TurnChip";
import { useNearViewport } from "./useNearViewport";
import { usePublishBusy } from "./TurnBusy";
import { useFullTurn } from "./useFullTurn";
import { probeRender } from "../../lib/RenderProbe";


export type TurnActions = {
  readonly onCancel: () => void;
  readonly onRegenerate: () => void;
  readonly onEdit: (text: string) => void;
  readonly onBranch: (messageId: string) => void;
  readonly onShowTimeline: (timelineId: string) => void;
};

export type TurnCardProps = {
  readonly view: TurnView;
  readonly sessionId: string;
  readonly cycles?: Cycles;
  readonly isLast: boolean;
  readonly traceTo?: string | null;
  readonly busy: boolean;
  readonly contextWindow?: number | null;
  readonly actions: TurnActions;
  readonly modelName?: (address: string) => string;
  readonly sessionType?: string | null;
  readonly editAsked?: number;
  readonly harnessName?: string | null;
  readonly beforeAnswer?: ReactNode;
  readonly councilRun?: CouncilRun | null | undefined;
  /** Keep the turn at least as tall as the free area, so the sent message sits at the top and the work fills the blank below. */
  readonly reserve?: boolean;
};

export { turnSpinnerStatus } from "../../feed/TurnWork";


/** A turn with clipped tool results reads its whole self when a work drawer opens; any other turn is drawn as it is. */
function TurnCardView(props: TurnCardProps) {
  // A paged turn can gain clipped results with an older page: it takes this path from the start, so the card is not remounted.
  return props.view.clipped === true || props.view.paged === true ? <ClippedTurnCard {...props} /> : <TurnCardBody {...props} />;
}

function ClippedTurnCard(props: TurnCardProps) {
  const view = useFullTurn(props.sessionId, props.view);
  return <TurnCardBody {...props} view={view} />;
}

function TurnCardBody({ view, sessionId, cycles, isLast, busy, actions, traceTo = null, contextWindow = null, modelName = (address) => address, sessionType = null, editAsked = 0, harnessName = null, beforeAnswer, councilRun, reserve = false }: TurnCardProps) {
  probeRender(`turn:${view.turnId}`);
  usePublishBusy(sessionId, isLast, busy);
  const [editing, setEditing] = useState<string | null>(null);
  const { ref: articleRef, near } = useNearViewport<HTMLElement>();
  const terminal = isTerminal(view.state);
  const fromPerson = view.trigger === null && view.assignmentResults.length === 0 && view.userText !== "";
  useEffect(() => {
    if (editAsked > 0 && terminal && fromPerson && !busy) {
      setEditing(view.userText);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editAsked]);
  const badge = badgeOf(view.state);
  const work = workOf(view);
  const answer = finalTextOf(view, work) ?? view.parts.flatMap((part) => (part.kind === "text" ? [part.text] : [])).join("\n\n");
  const block = sessionType === COUNCIL_SESSION_TYPE ? parseAgentBlock(answer).block : null;
  const answerText = block?.kind === AgentBlockKind.Council ? block.text : answer;

  const editForm =
    editing === null ? undefined : (
      <form
        className="flex w-full flex-col gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          actions.onEdit(editing);
          setEditing(null);
        }}
      >
        <Textarea aria-label="Edit message" value={editing} onChange={(event) => setEditing(event.target.value)} rows={3} />
        <div className="flex gap-2">
          <Button type="submit" size="sm" disabled={editing.trim() === "" || busy}>
            Regenerate with this
          </Button>
          <Button type="button" size="sm" variant="outline" onClick={() => setEditing(null)}>
            Cancel edit
          </Button>
        </div>
      </form>
    );

  const turnContext = { sessionId, turnId: view.turnId, turnState: view.state, sessionType, route: "chat" };
  const row = { view, cycles, isLast, terminal, busy, answerText, traceTo, contextWindow, actions, edit: setEditing, near };
  const slotContext = { ...turnContext, row };

  const state =
    view.state === TurnStage.FinalAnswer || view.state === TurnStage.Running ? null : (
      <Badge variant={badge.variant} data-slot="turn-state" data-state={view.state}>
        {badge.label}
      </Badge>
    );
  const footer = (
    <>
      {terminal ? <TurnChip sessionId={sessionId} turnId={view.turnId} /> : null}
      <TooltipGroup>
        {!terminal && isLast ? <MessageStop onStop={actions.onCancel} /> : null}
        {state}
        <Slot slot={UiSlot.TurnStateBadge} ctx={turnContext} />
        <RevealActions>
          <Slot slot={UiSlot.TurnAssistantActions} ctx={slotContext} />
        </RevealActions>
      </TooltipGroup>
    </>
  );

  const userFooter =
    editing !== null || view.userText === "" || view.trigger !== null || view.assignmentResults.length > 0 ? undefined : (
      <TooltipGroup>
        <RevealActions>
          <Slot slot={UiSlot.TurnUserActions} ctx={slotContext} />
        </RevealActions>
      </TooltipGroup>
    );

  const beforeSeparators = view.separators.filter((separator) => !isAfterSeparator(separator) && !isDuringSeparator(separator));
  const afterSeparators = view.separators.filter(isAfterSeparator);

  return (
    <article ref={articleRef} className="flex flex-col gap-3" style={reserve ? { minHeight: "var(--transcript-avail, 0px)" } : undefined} data-turn={view.turnId} data-state={view.state} data-reserve={reserve ? "true" : undefined}>
      <Slot slot={UiSlot.TurnBefore} ctx={turnContext} />
      <TurnSeparators separators={beforeSeparators} modelName={modelName} />
      <TurnMessages view={view} sessionId={sessionId} sessionType={sessionType} userContent={editForm} footer={footer} userFooter={userFooter} harnessName={harnessName} beforeAnswer={beforeAnswer} councilRun={councilRun} />
      <TurnSeparators separators={afterSeparators} modelName={modelName} />
      <Slot slot={UiSlot.TurnAfter} ctx={turnContext} />
    </article>
  );
}

export const TurnCard = memo(TurnCardView, (before, after) => {
  const skipped = (name: string): boolean => name === "actions" || (name === "busy" && !after.isLast);
  const next = (Object.keys(after) as (keyof TurnCardProps)[]).filter((name) => !skipped(name));
  const kept = (Object.keys(before) as (keyof TurnCardProps)[]).filter((name) => !skipped(name));
  return next.length === kept.length && next.every((name) => Object.is(after[name], before[name]));
});
