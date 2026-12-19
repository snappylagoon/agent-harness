import { Loader2Icon } from "lucide-react";
import { memo, useEffect, useState } from "react";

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
import { TurnSeparators } from "./Separators";
import { SkillLoadedRows, SkillToolsRows } from "./SkillLoadedRow";
import { TurnMessages } from "./TurnMessages";
import { TurnChip } from "../changes/TurnChip";
import { useNearViewport } from "./useNearViewport";
import { usePublishBusy } from "./TurnBusy";
import { probeRender } from "../../lib/RenderProbe";

// One exchange: the messages (TurnMessages; an ask is answered in the composer's context menu), the state as a Badge, usage as Context, and the actions that make sense for
// the turn's state as message actions (Button + Tooltip).

export type TurnActions = {
  readonly onCancel: () => void;
  readonly onRetry: () => void;
  readonly onRegenerate: () => void;
  readonly onEdit: (text: string) => void;
  readonly onBranch: (messageId: string) => void;
  /** Show the timeline that holds another version of this message. */
  readonly onShowTimeline: (timelineId: string) => void;
};

export type TurnCardProps = {
  readonly view: TurnView;
  readonly sessionId: string;
  /** The other versions of this turn's messages, when it has any. */
  readonly cycles?: Cycles;
  /** The last turn of the timeline: only it can be retried or canceled. */
  readonly isLast: boolean;
  /** Where the trace viewer for this turn is, or null to show no link. */
  readonly traceTo?: string | null;
  readonly busy: boolean;
  /** The context window of the session's model in tokens, when known. */
  readonly contextWindow?: number | null;
  readonly actions: TurnActions;
  /** The name of a model address for the dividers; the address itself when it is not known. */
  readonly modelName?: (address: string) => string;
  /** The session's type, for the hint of a turn that ran out of steps. */
  readonly sessionType?: string | null;
  /** A count that grows when `/edit` asks for this message to open for editing (the last turn only; 0 otherwise). */
  readonly editAsked?: number;
  /** Display name of a non-default harness (e.g. "Codex", "Antigravity"); null for the built-in harness ("agha"). */
  readonly harnessName?: string | null;
};

/** The live spinner text: while preparing a turn on an external harness, say which harness we are waiting for. */
export function turnSpinnerStatus(
  view: Pick<TurnView, "parts" | "streaming" | "reasoning">,
  harnessName: string | null,
): { readonly label: string; readonly aria: string } {
  const preparing = view.parts.length === 0 && view.streaming === "" && view.reasoning === "";
  if (preparing && harnessName !== null && harnessName !== "") {
    return { label: `Waiting for ${harnessName}…`, aria: `Waiting for ${harnessName}` };
  }
  return { label: "Working…", aria: "Working" };
}

function TurnCardView({ view, sessionId, cycles, isLast, busy, actions, traceTo = null, contextWindow = null, modelName = (address) => address, sessionType = null, editAsked = 0, harnessName = null }: TurnCardProps) {
  probeRender(`turn:${view.turnId}`);
  usePublishBusy(sessionId, isLast, busy);
  const [editing, setEditing] = useState<string | null>(null);
  const { ref: articleRef, near } = useNearViewport<HTMLElement>();
  const terminal = isTerminal(view.state);
  // A delegate's result is not something the person said: nothing to copy, edit or regenerate.
  const fromPerson = view.trigger === null && view.delegateResults.length === 0 && view.userText !== "";
  useEffect(() => {
    if (editAsked > 0 && terminal && fromPerson && !busy) {
      setEditing(view.userText);
    }
    // Only a new ask opens it: the message and the state are read as they are then.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editAsked]);
  const badge = badgeOf(view.state);
  // What the person sees, as markdown source: the text parts of the answer in order.
  // Copy takes the final message only; a turn with no final message (it ended on a step) offers every text it said.
  const work = workOf(view);
  const answerText = finalTextOf(view, work) ?? view.parts.flatMap((part) => (part.kind === "text" ? [part.text] : [])).join("\n\n");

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

  // What a plugin's entry under a message may read (docs/specs/UI_SLOTS.md, "Context").
  const turnContext = { sessionId, turnId: view.turnId, turnState: view.state, sessionType, route: "chat" };
  const row = { view, cycles, isLast, terminal, busy, answerText, traceTo, contextWindow, actions, edit: setEditing, near };
  const slotContext = { ...turnContext, row };

  // The answer's row, from the left: the stop button, the state pill (and a plugin's badge), then the built-in actions (versions, copy, rating, regenerate,
  // branch, options, retry: features/chat/TurnActionEntries.tsx) and a plugin's after them, then the chip. The plain "answered" state says nothing the answer does not, so only the other states keep
  // their Badge (a running one has none). Tokens, cost and the trace are in the options.
  // A running turn shows "Working for Ns" above its steps (WorkDrawer.tsx) and a spinner row under them, while it runs and not while it waits for a person.
  const working = view.live && view.state === TurnStage.Running;
  const spinner = turnSpinnerStatus(view, harnessName);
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
    editing !== null || view.userText === "" || view.trigger !== null || view.delegateResults.length > 0 ? undefined : (
      <TooltipGroup>
        <RevealActions>
          <Slot slot={UiSlot.TurnUserActions} ctx={slotContext} />
        </RevealActions>
      </TooltipGroup>
    );

  return (
    <article ref={articleRef} className="flex flex-col gap-3" data-turn={view.turnId} data-state={view.state}>
      <Slot slot={UiSlot.TurnBefore} ctx={turnContext} />
      <TurnSeparators separators={view.separators} modelName={modelName} />
      <SkillLoadedRows loads={view.skillLoads} />
      <SkillToolsRows checks={view.skillChecks} />
      <TurnMessages view={view} sessionId={sessionId} sessionType={sessionType} userContent={editForm} footer={footer} userFooter={userFooter}>
        {working ? (
          <div data-slot="turn-spinner-row" className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2Icon aria-label={spinner.aria} role="status" data-slot="turn-spinner" className="size-4 motion-safe:animate-spin" />
            <span aria-hidden="true">{spinner.label}</span>
          </div>
        ) : null}
      </TurnMessages>
      <Slot slot={UiSlot.TurnAfter} ctx={turnContext} />
    </article>
  );
}

/**
 * A card draws again only when its own turn changes. `actions` is left out of the comparison on purpose: it is a fresh object of closures on every render of the
 * page, and what they call (`mutate` of the page's mutations, `setTimelineId`) is stable, while the turn they act on is `view`, which is compared. Without this
 * every card of a long thread draws again on each event of the page (a streamed token, the dock's height, a refetch). `busy` counts only for the last card: an
 * older card uses it for the disabled state of its buttons, and those read it from the store of TurnBusy.tsx.
 */
export const TurnCard = memo(TurnCardView, (before, after) => {
  const skipped = (name: string): boolean => name === "actions" || (name === "busy" && !after.isLast);
  const next = (Object.keys(after) as (keyof TurnCardProps)[]).filter((name) => !skipped(name));
  const kept = (Object.keys(before) as (keyof TurnCardProps)[]).filter((name) => !skipped(name));
  return next.length === kept.length && next.every((name) => Object.is(after[name], before[name]));
});
