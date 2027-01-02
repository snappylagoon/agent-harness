import { Button } from "@/components/ui/button";
import { MessageRow } from "../../features/chat/MessageReveal";
import { BubbleSide, MessageBubble } from "../../features/chat/MessageBubble";
import { CHAT_CONTAINER, CHAT_GUTTERS } from "../../features/chat/ComposerDock";
import { firstTurnView, phaseOfSendStep } from "../../features/chat/FirstTurn";
import { PendingSessionKind, canRetry, isBusy } from "../../features/chat/PendingSession";
import type { PendingState } from "../../features/chat/PendingSession";
import { WorkLayout } from "../../features/chat/WorkDrawer";
import { workOf } from "../../feed/TurnWork";
import { discardPending, retryPending } from "../sessions/OptimisticSend";
import { navigate } from "../../router/Router";
import { SESSIONS_ROUTE } from "../sessions/paths";


export function PendingChat({ state }: { readonly state: PendingState }) {
  if (state.kind !== PendingSessionKind.Creating && state.kind !== PendingSessionKind.Failed) return null;
  const message = state.kind !== PendingSessionKind.Failed ? "" : state.error instanceof Error ? state.error.message : String(state.error);
  const view = isBusy(state) ? firstTurnView(state.externalRef, state.text, phaseOfSendStep(state.step)) : null;
  return (
    <section aria-label="Chat" data-state={state.kind} className={`${CHAT_CONTAINER} main-surface relative flex min-w-0 flex-1 flex-col overflow-hidden`}>
      { }
      <header className="chat-header relative z-20 flex h-(--chrome-height) shrink-0 items-center gap-2 border-b">
        <span className="truncate text-sm font-medium">Untitled session</span>
      </header>
      <div className={`flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pt-6 ${CHAT_GUTTERS}`}>
        <MessageRow align="end">
          <MessageBubble side={BubbleSide.Right}><span className="whitespace-pre-wrap">{state.text}</span></MessageBubble>
        </MessageRow>
        {view === null ? null : (
          <MessageRow className="flex-col">
            <WorkLayout view={view} work={workOf(view)} nodes={[]} tail={null} />
          </MessageRow>
        )}
        {canRetry(state) ? (
          <div role="alert" aria-label="Message send error" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
            <span>The message was not sent{message === "" ? "." : `: ${message}`}</span>
            <Button type="button" size="sm" onClick={() => retryPending(state.sessionId)}>Retry</Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => { discardPending(state.sessionId); navigate(SESSIONS_ROUTE); }}>Discard</Button>
          </div>
        ) : null}
      </div>
    </section>
  );
}
