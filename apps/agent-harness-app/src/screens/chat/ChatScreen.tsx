import "./chat-chrome.css";

import { PendingEventKind, PendingSessionKind, dispatchPending, usePendingSession } from "../../features/chat/PendingSession";
import { firstTurnView, hasUserMessage, isFirstTurnId, slotOf, storedFirst, withFirstText } from "../../features/chat/FirstTurn";
import { PendingChat } from "./PendingChat";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArchiveIcon } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { MessageScrollerContent, MessageScrollerItem } from "@/components/ui/message-scroller";
import { TranscriptScroller } from "../../features/chat/TranscriptScroller";
import type { TranscriptScrollerHandle } from "../../features/chat/TranscriptScroller";
import { MessageRail } from "../../features/chat/MessageRailView";
import { railMarkOf, railMarksOf } from "../../features/chat/MessageRail";
import { useDelegatesOfRoot } from "../../features/subagents/useDelegates";
import { emptyLiveTurn } from "../../feed/Reducer";
import { useClient } from "../../client/ClientProvider";
import { isLoaded, loadState } from "../../client/LoadState";
import { keys } from "../../client/Query";
import { isTerminal } from "../../feed/TurnStage";
import { viewOfLive } from "../../feed/TurnView";
import type { TurnView } from "../../feed/TurnView";
import { actionsOff, modeOf, mutationOf } from "./ChatMode";
import { TRANSCRIPT_WINDOW, hiddenTurns, readTranscript, viewOfStored, widenedWindow } from "../../features/chat/Transcript";
import type { Transcript } from "../../features/chat/Transcript";
import { Overlay, OverlayEventType, reduceOverlay } from "./Overlay";
import { ChatAside } from "./ChatAside";
import { ThreadNotice } from "./ThreadNotice";
import { useAnswer } from "../../features/approvals/Approvals";
import { contextWindowOf } from "../../features/chat/Adapter";
import { StableComposerSlot } from "../../features/surfaces/StableComposerSlot";
import { boxKey, boxSendStore } from "../../modules/ComposerApi";
import { runSend, startRequest } from "../../features/chat/SendSteps";
import type { AskAnswer } from "../../features/chat/ComposerContextMenu";
import { AskKind, openAskOf } from "../../features/chat/ComposerContextMenuAsk";
import type { OpenAsk } from "../../features/chat/ComposerContextMenuAsk";
import { CHAT_CONTAINER, CHAT_GUTTERS, ComposerDock, dockPadding, useDock } from "../../features/chat/ComposerDock";
import { useOfferings } from "../../features/models/Offerings";
import { MODEL_LABEL, turnSettings } from "../../features/chat/Settings";
import { Suggestions } from "../../features/chat/Suggestions";
import { useMarkSeen } from "../../features/chat/useMarkSeen";
import { TurnCard } from "../../features/chat/TurnCard";
import { effectiveHarness, harnessLabel } from "../../features/chat/HarnessSelectorModel";
import { INHERIT_HARNESS } from "../../features/sessions/HarnessChoices";
import { useHarnessStatus } from "../../features/settings/UseHarnessStatus";
import { useFollow } from "../../features/chat/useFollow";
import { RegenEventKind, RegenKind, isOptimistic, pendingView, requestShown, seededThread, slotKeyOf } from "../../features/chat/RegenBranch";
import type { RegenRequest } from "../../features/chat/RegenBranch";
import { useRegenBranch } from "../../features/chat/useRegenBranch";
import { useSessionWatch } from "../../features/chat/useSessionWatch";
import { FollowEventType } from "../../features/chat/ScrollFollow";
import type { FollowEvent } from "../../features/chat/ScrollFollow";
import { sendScrollOf } from "../../features/chat/SendScroll";

/** What a send in flight may ask of its scroller, and when: only its reveal when it asked for one (a send queued, refused or answered earlier asks nothing). */
type SendAsk = FollowEvent | null;
import { cyclesOf } from "../../features/chat/Versions";
import { isArchived } from "../../features/sessions/Edit";
import { useSessionActions } from "../../features/sessions/Actions";
import { SessionSettingsDialog } from "../../features/sessions/SessionSettingsDialog";
import { PresenceBar } from "../../features/notifications/PresenceBar";
import { BackButton } from "../../features/sessions/BackButton";
import { SessionPicker } from "../../features/sessions/SessionPicker";
import { useFlag } from "../../features/settings/Flags";
import { clearTurnAsk, useTurnAsk } from "../../features/board/OpenAtTurn";
import { messageOf } from "../../lib/Errors";
import { notifyError } from "../../lib/Toast";
import { probeRender } from "../../lib/RenderProbe";
import { navigate, pathFor } from "../../router/Router";
import { Tip, TooltipGroup } from "../../features/sidebar/Tip";
import { Slot } from "../../slots/Slot";
import { UiSlot } from "../../slots/Slots";
import type { ContextReference } from "../../slots/Slots";
import { SESSION_ROUTE } from "../sessions/paths";
import { TRACE_ROUTE } from "../traces/paths";

/** The wait that joins a burst of session changes into one read of the chat. */
const WATCH_BATCH_MS = 250;

// The chat of one session (a tab of the chat workspace, `ChatWorkspace.tsx`): the stored turns of a timeline, the live turn on top of them (in a Message Scroller that keeps the place while
// a reply streams), a Prompt Input, and the actions on turns. Transient failures are toasts.

type Outgoing = { readonly text: string; readonly files: readonly File[]; readonly references?: readonly ContextReference[] | undefined };

/** `embedded`: shown in a tab of another chat's workspace, so the workspace owns its title band. */
/** `workspaceId` and `onShowChat`: the workspace whose tab this is and how to show its Chat tab (the Back button of an agent's session). `shortcut` false: another view of the workspace is shown, so Alt+Left is its. */
type ChatViewProps = { sessionId: string; visible?: boolean; embedded?: boolean; workspaceId?: string | null; onShowChat?: () => void; shortcut?: boolean };
/** `first`: the first message of a new session, sent and not yet read back (`PendingSession.ts`, `settling`). */
type FirstSend = { readonly sessionId: string; readonly text: string; readonly externalRef: string };

/** Keep stored turn metadata until the live feed supplies it. */
function withStoredContext(live: TurnView, stored?: TurnView): TurnView {
  if (stored === undefined) return live;
  return {
    ...live,
    trigger: live.trigger ?? stored.trigger,
    jobId: live.jobId ?? stored.jobId,
    delegateResults: live.delegateResults.length > 0 ? live.delegateResults : stored.delegateResults,
    userText: live.userText === "" ? stored.userText : live.userText,
    separators: live.separators.length > 0 ? live.separators : stored.separators,
    startedAt: live.startedAt ?? stored.startedAt,
  };
}

/** The chat of a session. While the session is one the client made and the host has not confirmed (the optimistic first message), the pending view shows the message; then the stored chat takes over in the same pane. */
export function ChatView(props: ChatViewProps) {
  const pending = usePendingSession(props.sessionId);
  // creating or failed: the host does not have the session yet. Settling: the host has the turn, so the stored chat opens at once and draws the person's message until a read holds it.
  return pending.kind === PendingSessionKind.Creating || pending.kind === PendingSessionKind.Failed ? <PendingChat state={pending} /> : <StoredChatView {...props} first={pending.kind === PendingSessionKind.Settling ? pending : null} />;
}

const TestChatMessages = lazy(() => import("../../features/markdown/TestChatMessages").then(module => ({ default: module.TestChatMessages })));

function StoredChatView({ sessionId, visible = true, embedded = false, workspaceId = null, onShowChat, shortcut = true, first = null }: ChatViewProps & { first?: FirstSend | null }) {
  const client = useClient();
  const queries = useQueryClient();
  const [timelineId, setTimelineId] = useState<string | null>(null);
  const [overlay, sendOverlay] = useReducer(reduceOverlay, Overlay.None);
  const openOverlay = (next: Exclude<Overlay, typeof Overlay.None>): void => sendOverlay({ type: OverlayEventType.Open, overlay: next });
  const closeOverlay = (which: Exclude<Overlay, typeof Overlay.None>): void => sendOverlay({ type: OverlayEventType.Close, overlay: which });
  const [testMessagesSession, setTestMessagesSession] = useState<string | null>(null);
  // The transcript's follow machine over this reader (docs/APP.md, "Transcript scrolling"): the send asks it to reveal the turn it started, and another chat drops what was pending.
  const scroller = useRef<TranscriptScrollerHandle | null>(null);
  const shownSession = useRef(sessionId);
  useEffect(() => {
    if (shownSession.current === sessionId) return;
    shownSession.current = sessionId;
    scroller.current?.cancel();
  }, [sessionId]);
  /** `/edit` asks the last message to open for editing: a count, so asking twice opens it twice. */
  const [editAsked, setEditAsked] = useState(0);
  const sessionActions = useSessionActions();
  const traceLinks = useFlag("traceLinks");
  const follower = useFollow(client, sessionId, visible);
  const regen = useRegenBranch();
  const regenNonce = useRef(0);
  const answer = useAnswer();
  const offerings = useOfferings();
  const dock = useDock();

  const session = useQuery({ queryKey: keys.sessions.get(sessionId), queryFn: () => client.sessions.get({ sessionId }) });
  const timelines = useQuery({ queryKey: keys.sessions.timelines(sessionId), queryFn: () => client.sessions.timelines({ sessionId }) });
  const activeTimeline = timelineId ?? session.data?.session.activeTimelineId ?? null;
  // Read at once, with the session: the host answers with the active timeline when none is named, so there is no wait for `sessions.get` to name it.
  const threadKey = keys.sessions.thread(sessionId, timelineId);
  const transcript = useQuery({
    queryKey: threadKey,
    // an optimistic branch is not on the server yet: its seeded thread is shown as it is until the server confirms (then one read of the news)
    enabled: !isOptimistic(regen.state),
    queryFn: () => readTranscript(client, sessionId, timelineId, queries.getQueryData<Transcript>(threadKey)),
  });

  // The turns of every branch (only once there is one), to find the other versions of each message.
  const branches = timelines.data?.items ?? [];
  const branchTurns = useQueries({
    queries: (branches.length > 1 ? branches : []).map((timeline) => ({
      queryKey: keys.sessions.turns(sessionId, timeline.id),
      queryFn: () => client.turns.list({ sessionId, timelineId: timeline.id }),
    })),
  });
  const turnsStamp = branchTurns.map((result) => result.dataUpdatedAt).join(",");
  const cycles = useMemo(() => {
    const byTimeline: Record<string, string[]> = {};
    (branches.length > 1 ? branches : []).forEach((timeline, index) => {
      byTimeline[timeline.id] = (branchTurns[index]?.data?.items ?? []).map((turn) => turn.id);
    });
    return activeTimeline === null || branches.length < 2 ? {} : cyclesOf(branches, byTimeline, activeTimeline);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timelines.data, activeTimeline, turnsStamp]);

  const labels = session.data?.session.labels;
  const settings = turnSettings(labels);
  const contextWindow = contextWindowOf(offerings.data?.find((offering) => offering.address === labels?.[MODEL_LABEL]));
  const harnessStatus = useHarnessStatus();
  const sessionSettings = useQuery({ queryKey: keys.sessions.settings(sessionId), queryFn: () => client.sessions.settings.get({ sessionId }), retry: false });
  const activeHarness = effectiveHarness(sessionSettings.data?.settings.effective);
  const activeHarnessName = activeHarness === INHERIT_HARNESS ? null : harnessLabel(activeHarness, harnessStatus.data?.harnesses ?? []).name;

  // What a local action needs to see at once: the stored turns, the queue and the session list (all under `sessions`). Everything else (approvals, usage,
  // the sub-agents, the agents) follows the bus events of the turn (`useBusInvalidation`, one debounce), so no event makes this page refetch the world.
  // Exact keys of THIS session (thread, timelines, turns, queue, row, context): never `keys.sessions.all`, which reads the git, settings and project queries again.
  const refresh = async (): Promise<void> => {
    await Promise.all(keys.sessions.boundaryOf(sessionId).map((queryKey) => queries.invalidateQueries({ queryKey })));
  };
  /** The turn-end hand-off: the thread is read again and awaited (the live card drops after it); the other keys are marked stale and read without a wait. */
  const refreshThread = async (): Promise<void> => {
    for (const queryKey of keys.sessions.boundaryOf(sessionId)) {
      if (queryKey[1] !== "thread") void queries.invalidateQueries({ queryKey });
    }
    await queries.invalidateQueries({ queryKey: keys.sessions.boundaryOf(sessionId)[0] });
  };

  // A turn the engine starts (a delegate's result reaching an idle lead) is not one this page started: the session's change stream says so, and the
  // stored turns are read again; the last one still running is then followed by the effect below.
  // Only a turn start (and a gap or reconnect) matters here: the end of a followed turn is handled by its follower, and the bus map reads the rest. Bursts join
  // into one trailing call per `WATCH_BATCH_MS`.
  const watchTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(watchTimer.current), []);
  useSessionWatch(client, sessionId, (change) => {
    if (change !== undefined && !(change.kind === "turn" && change.change === "started")) return;
    watchTimer.current ??= setTimeout(() => {
      watchTimer.current = undefined;
      void refresh();
    }, WATCH_BATCH_MS);
  });

  /** A message waiting behind the turn starts the next one the moment this ends; look again a little later in case the first look came first. */
  const settleQueue = (): void => {
    if ((queries.getQueryData<{ items: readonly unknown[] }>(keys.sessions.queue(sessionId))?.items.length ?? 0) > 0) {
      setTimeout(() => void refresh(), 700);
    }
  };

  /** Follow a turn; when it ends, reload the stored turns and only then drop the live view, so nothing flickers. */
  const watch = (turnId: string, userText: string): void => {
    follower.follow(
      turnId,
      userText,
      () => {
        void refreshThread().then(() => follower.clear());
        settleQueue();
      },
      () => void refresh(),
    );
  };

  /** The server says what happened: a turn started (watch it), or the message was queued (the queue chip shows it). A prompt command answers the same way. */
  const settle = (started: { readonly turn: { readonly id: string } | null }, text: string): void => {
    if (started.turn !== null) {
      watch(started.turn.id, text);
    }
    void refresh();
  };

  /** The send in flight, the stored turns when it went out (to tell a new turn from a read that already holds one), and the follow event it may ask (None: already answered, replaced, or refused). */
  const pendingSend = useRef<{ readonly stored: number; event: SendAsk } | null>(null);
  const send = useMutation({
    mutationFn: async ({ text, files, references }: Outgoing) => {
      const result: { value: Awaited<ReturnType<typeof client.turns.start>> | null } = { value: null };
      await runSend(boxSendStore(boxKey(sessionId)), {
        create: async () => sessionId,
        attach: (id, file, signal) => client.files.attach({ sessionId: id, name: file.name }, file, { contentType: file.type === "" ? "application/octet-stream" : file.type, signal }),
        start: async (id, message, idempotencyKey, signal) => {
          result.value = await client.turns.start(startRequest({ sessionId: id, message, references, timelineId: activeTimeline, settings }), { idempotencyKey, signal });
        },
      }, files, text);
      if (result.value === null) throw new Error("This session already has a send in flight.");
      return result.value;
    },
    onMutate: () => {
      // Asked when the send goes out, on the state of the follow machine then: a reveal that a cancel, a jump or a person's own scroll took over meanwhile is not started again (SendScroll.ts).
      const stored = queries.getQueryData<Transcript>(threadKey)?.items.length ?? 0;
      const event = scroller.current === null ? null : sendScrollOf(scroller.current.state(), stored, stored + 1);
      pendingSend.current = { stored, event: event !== null && event.type === FollowEventType.RevealRequired ? event : null };
    },
    onSuccess: (started, { text }) => {
      settle(started, text);
      // Only a turn that started (not a queued message, a command or a refusal) has a user message to reveal, and only when the thread now holds it (a new turn).
      const asked = pendingSend.current;
      pendingSend.current = null;
      if (asked === null || asked.event === null || started.turn === null || scroller.current === null) return;
      // The thread already holds the new turn (the turn's own read may have brought it): only then is there a message to reveal.
      if ((queries.getQueryData<Transcript>(threadKey)?.items.length ?? 0) > asked.stored) scroller.current.send(asked.event);
    },
    onError: (error) => { pendingSend.current = null; notifyError(error); },
    onSettled: (_result, _error, { files }) => files.length === 0 ? undefined : queries.invalidateQueries({ queryKey: keys.files.all }),
  });

  /** A person moves to another branch: an optimistic branch still in flight is no longer the one they look at. */
  const showTimeline = useCallback((id: string | null): void => {
    regen.send({ type: RegenEventKind.Navigated });
    setTimelineId(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * Regenerate (`text` null) or edit a turn: the branch is drawn in this frame (the thread of the new timeline is seeded with the turns before the target, a pending card
   * follows them) and the call goes out with the ids the client chose. The server's answer confirms it in place; a refusal puts the old thread back.
   */
  const branchAgain = (turnId: string, text: string | null): void => {
    const current = queries.getQueryData<Transcript>(threadKey);
    if (current === undefined || isOptimistic(regen.current())) return;
    const request: RegenRequest = { nonce: (regenNonce.current += 1), targetTurnId: turnId, text, baseTimelineId: timelineId, timelineId: crypto.randomUUID(), externalRef: crypto.randomUUID() };
    const seeded = seededThread(current, request);
    if (seeded === null) return;
    const target = current.items.find((item) => item.turn.id === turnId);
    const userText = pendingView(request, target === undefined ? null : viewOfStored(target)).userText;
    queries.setQueryData(keys.sessions.thread(sessionId, request.timelineId), seeded);
    regen.send({ type: RegenEventKind.Requested, request });
    setTimelineId(request.timelineId);
    const base = { sessionId, turnId, newTimelineId: request.timelineId, externalRef: request.externalRef, ...(settings === undefined ? {} : { settings }) };
    const call = text === null ? client.sessions.regenerate(base) : client.sessions.editAndRegenerate({ ...base, message: text });
    call.then(
      (result) => {
        const next = regen.send({ type: RegenEventKind.Accepted, nonce: request.nonce, turnId: result.turn.id, timelineId: result.timeline.id });
        if (next.kind !== RegenKind.Confirmed) {
          // the person went elsewhere: the branch exists, the versions list learns of it
          void queries.invalidateQueries({ queryKey: keys.sessions.timelines(sessionId) });
          return;
        }
        if (result.timeline.id !== request.timelineId) {
          queries.setQueryData(keys.sessions.thread(sessionId, result.timeline.id), { ...seeded, timeline: result.timeline });
          setTimelineId(result.timeline.id);
        }
        watch(result.turn.id, userText);
        // one read of the news of the new branch (the thread key is enabled again), and what the branch changed in the lists
        for (const key of [keys.sessions.timelines(sessionId), keys.sessions.get(sessionId), keys.sessions.queue(sessionId)]) void queries.invalidateQueries({ queryKey: key });
      },
      (error: unknown) => {
        const next = regen.send({ type: RegenEventKind.Rejected, nonce: request.nonce, error });
        queries.removeQueries({ queryKey: keys.sessions.thread(sessionId, request.timelineId) });
        if (next.kind === RegenKind.Failed) {
          setTimelineId(request.baseTimelineId);
          notifyError(error);
        }
      },
    );
  };

  const cancel = useMutation({
    mutationFn: (turnId: string) => client.turns.cancel({ sessionId, turnId }),
    onSuccess: () => void refresh(),
    onError: notifyError,
  });

  const branch = useMutation({
    mutationFn: (messageId: string) => client.sessions.branchFromMessage({ sessionId, messageId, ...(activeTimeline === null ? {} : { timelineId: activeTimeline }) }),
    onSuccess: async (result) => {
      await queries.invalidateQueries({ queryKey: keys.sessions.all });
      navigate(pathFor(SESSION_ROUTE, { id: result.session.id }));
    },
    onError: notifyError,
  });

  useEffect(() => {
    if (follower.error !== null) {
      notifyError(follower.error);
    }
  }, [follower.error]);

  const stored = useMemo(() => (transcript.data?.items ?? []).map(viewOfStored), [transcript.data]);

  // A turn that was still going when the page opened (a restart, another window): follow it from the start of its feed.
  const last = stored[stored.length - 1];
  useEffect(() => {
    if (last !== undefined && !isTerminal(last.state) && follower.turnId === null) {
      follower.follow(
        last.turnId,
        last.userText,
        () => {
          void refreshThread().then(() => follower.clear());
          settleQueue();
        },
        () => void refresh(),
      );
    }
    // The follower's turn is a dependency: a queued message that starts as the turn ends is already in the list when the old view clears.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [last?.turnId, last?.state, follower.turnId]);

  // Only membership and the user's opening text affect the history structure. Token deltas replace one displayed card below.
  const liveId = follower.live === null ? null : follower.turnId;
  const liveUserText = follower.live?.userText ?? "";
  const merged: TurnView[] = useMemo(() => {
    probeRender("transcript-structure");
    if (liveId === null) {
      return stored;
    }
    const liveView = viewOfLive(emptyLiveTurn(liveUserText, liveId), liveId);
    const index = stored.findIndex((view) => view.turnId === liveId);
    if (index === -1) {
      return [...stored, liveView];
    }
    return stored.map((view, at) => at === index ? withStoredContext(liveView, view) : view);
  }, [stored, liveId, liveUserText]);

  const liveBase = useMemo(() => liveId === null ? undefined : stored.find((view) => view.turnId === liveId), [stored, liveId]);
  const liveView = useMemo(() => {
    if (follower.live === null || liveId === null) return null;
    const live = viewOfLive(follower.live, liveId);
    return withStoredContext(live, liveBase);
  }, [follower.live, liveId, liveBase]);

  // An optimistic branch is drawn after the turns of its seeded thread, until the server names the turn (or a read already holds it).
  const threadViews: TurnView[] = useMemo(() => {
    const optimistic = requestShown(regen.state);
    const confirmed = regen.state.kind === RegenKind.Confirmed ? regen.state.turnId : null;
    // nothing to add once a read or the live view holds the turn of the request
    if (optimistic === null || (confirmed !== null && merged.some((view) => view.turnId === confirmed)) || transcript.data?.items.some((item) => item.turn.externalRef === optimistic.externalRef)) {
      return merged;
    }
    const base = queries.getQueryData<Transcript>(keys.sessions.thread(sessionId, optimistic.baseTimelineId))?.items.find((item) => item.turn.id === optimistic.targetTurnId);
    return [...merged.filter((view) => confirmed === null || view.turnId !== confirmed), pendingView(optimistic, base === undefined ? null : viewOfStored(base))];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [merged, regen.state, transcript.data]);

  // The first message of a new session is drawn at once (never a skeleton) until a read of the thread holds the turn the client named; the card keeps its key then.
  const firstRef = useRef<string | null>(null);
  if (first !== null) firstRef.current = first.externalRef;
  const heldFirst = useMemo(() => firstRef.current === null ? null : storedFirst(transcript.data?.items, firstRef.current), [transcript.data, first?.externalRef]);
  // The read of a turn the host just started has no user message yet (it is written when the run begins): the person's text is put into that card until it has one.
  const firstAt = useMemo(() => heldFirst === null ? -1 : threadViews.findIndex((view) => view.turnId === heldFirst.id), [threadViews, heldFirst]);
  const views: TurnView[] = useMemo(() => {
    if (first === null) return threadViews;
    if (firstAt < 0) return [...threadViews, firstTurnView(first.externalRef, first.text)];
    return threadViews.map((view, at) => (at === firstAt ? withFirstText(view, first.text) : view));
  }, [threadViews, first, firstAt]);
  const firstView = firstAt >= 0 ? threadViews[firstAt] : undefined;
  const firstHasMessage = firstView !== undefined && hasUserMessage(liveView?.turnId === firstView.turnId ? liveView : firstView);
  useEffect(() => {
    if (first !== null && firstHasMessage) dispatchPending({ kind: PendingEventKind.Confirmed, sessionId, externalRef: first.externalRef });
  }, [first, firstHasMessage, sessionId]);
  const presented = (view: TurnView): TurnView => {
    const current = liveView?.turnId === view.turnId ? liveView : view;
    return first !== null && heldFirst?.id === current.turnId ? withFirstText(current, first.text) : current;
  };
  const slotKey = (turnId: string): string => slotOf(turnId, firstRef.current, heldFirst?.id ?? null) ?? slotKeyOf(regen.state, turnId);

  const modelName = useCallback((address: string): string => offerings.data?.find((offering) => offering.address === address)?.name ?? address, [offerings.data]);

  // The newest turns are drawn; the rest is one press away (`features/chat/Transcript.ts`). The window is of one session: another session starts again.
  const [widened, setWidened] = useState<{ readonly sessionId: string; readonly size: number }>({ sessionId, size: TRANSCRIPT_WINDOW });
  const windowSize = widened.sessionId === sessionId ? widened.size : TRANSCRIPT_WINDOW;
  const hidden = hiddenTurns(views.length, windowSize);
  const railDelegates = useDelegatesOfRoot(sessionId).query.data;
  const railAgentRefs = useMemo(() => new Map(railDelegates?.map(item => [item.id, item.agentRef]) ?? []), [railDelegates]);
  const railMarks = useMemo(() => { probeRender("transcript-rail"); return railMarksOf(views, railAgentRefs); }, [views, railAgentRefs]);
  /** A mark of a turn the window left out draws it first (the same as "Show earlier turns"). */
  const revealTurn = (turnId: string): void => {
    const at = views.findIndex((view) => view.turnId === turnId);
    if (at >= 0 && at < hidden) setWidened({ sessionId, size: views.length - at });
  };

  // A task's origin link opens this chat at a turn (`features/board/OpenAtTurn.ts`): draw the turn if the window left it out, scroll to it, then forget the ask.
  const turnAsk = useTurnAsk();
  useEffect(() => {
    if (turnAsk === null || turnAsk.sessionId !== sessionId || !transcript.isSuccess) return;
    const at = views.findIndex((view) => view.turnId === turnAsk.turnId);
    if (at < 0) {
      clearTurnAsk(turnAsk.nonce);
      return;
    }
    if (at < hidden) {
      revealTurn(turnAsk.turnId);
      return;
    }
    const article = Array.from(document.querySelectorAll<HTMLElement>("[data-turn]")).find((one) => one.dataset.turn === turnAsk.turnId);
    if (article !== undefined) {
      article.scrollIntoView?.({ block: "start" });
      clearTurnAsk(turnAsk.nonce);
    }
    // revealTurn only reads the views and the window; the ask, the views and the hidden count are what changes the answer.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [turnAsk, sessionId, transcript.isSuccess, views, hidden]);

  const lastView = views[views.length - 1];
  const open = lastView === undefined ? undefined : presented(lastView);
  const running = open !== undefined && open.live;
  useMarkSeen(sessionId, running);
  const archived = session.data !== undefined && isArchived(session.data.session);
  const transcriptState = loadState(transcript);
  const mutation = mutationOf({ send: send.isPending, regenerate: false, answer: answer.isPending, cancel: cancel.isPending, branch: branch.isPending });
  const mode = modeOf({ transcript: transcriptState, hasTurns: views.length > 0, archived, running, mutation });
  const busy = actionsOff(mode);

  /** The person's answer to the ask the composer's context menu shows: the same two calls for an approval and for a question. */
  const respond = async (ask: OpenAsk, reply: AskAnswer): Promise<void> => {
    const base = { sessionId, turnId: ask.turnId, askId: ask.askId };
    await answer.mutateAsync(reply.kind === AskKind.Approval ? { ...base, approved: reply.approved, duration: reply.duration } : { ...base, replies: reply.replies });
  };

  if (session.isError) {
    return (
      <Alert variant="destructive">
        <AlertDescription>{messageOf(session.error)}</AlertDescription>
      </Alert>
    );
  }

  // What a plugin's entry around the thread may read (docs/specs/UI_SLOTS.md, "Context"). These slots add around the thread, never over it.
  const slotContext = { sessionId, sessionType: session.data?.session.sessionType ?? null, route: "chat" };
  return (
    <section aria-label="Chat panel" className={`${CHAT_CONTAINER} relative flex min-w-0 flex-1 flex-col overflow-hidden`}>
      {/* The header keeps only what a conversation needs at hand: the session title and
          selector, then Attachments, Settings (branches, details, usage and the settings of the session are in that dialog) and New session. Its own
          layer (relative z-20) above the history: the session selector opens out of it, over the thread. It never wraps; titles truncate. */}
      {embedded ? (
        <div data-chat-embedded-header className="flex h-(--chrome-height) shrink-0 items-center empty:hidden">
          <BackButton parentId={session.data?.session.parentSessionId ?? null} workspaceId={workspaceId} {...(onShowChat === undefined ? {} : { onShowChat })} />
        </div>
      ) : (
      <header className="chat-header relative z-20 flex h-(--chrome-height) shrink-0 items-center gap-2 overflow-x-auto border-b">
        <TooltipGroup>
          <BackButton parentId={session.data?.session.parentSessionId ?? null} workspaceId={workspaceId} keys={shortcut} />
          <SessionPicker currentId={sessionId} title={session.data?.session.title ?? "Untitled session"} />
          <PresenceBar sessionId={sessionId} />
          <div className="chat-header-actions ml-auto flex shrink-0 items-center gap-2">
            <Slot
              slot={UiSlot.ChatHeaderActions}
              ctx={{
                sessionId,
                sessionType: session.data?.session.sessionType ?? null,
                route: "chat",
                header: {
                  attachmentsOpen: overlay === Overlay.Attachments,
                  setAttachmentsOpen: (open) => (open ? openOverlay(Overlay.Attachments) : closeOverlay(Overlay.Attachments)),
                  openSettings: () => openOverlay(Overlay.Settings),
                },
              }}
            />
          </div>
        </TooltipGroup>
      </header>
      )}
      <SessionSettingsDialog sessionId={overlay === Overlay.Settings ? sessionId : null} onClose={() => closeOverlay(Overlay.Settings)} shownTimelineId={timelineId ?? timelines.data?.activeTimelineId ?? null} onShowTimeline={showTimeline} />
      {archived ? (
        <Alert className="m-4 flex w-auto items-center gap-2 py-1.5 @xl/chat:mx-6 @3xl/chat:mx-8" role="status">
          <ArchiveIcon className="shrink-0" />
          <AlertTitle className="shrink-0">Archived</AlertTitle>
          <AlertDescription className="min-w-0 flex-1 truncate" title="This session is read-only. Restore it to continue the conversation.">Read-only. Restore to continue.</AlertDescription>
          <Button type="button" size="sm" variant="outline" className="shrink-0" disabled={sessionActions.restore.isPending} onClick={() => sessionActions.restore.mutate(sessionId)}>
            Restore
          </Button>
        </Alert>
      ) : null}

      <div className="flex min-h-0 flex-1">
        {/* The chat column: the history scrolls under the composer (absolute at its bottom), so the scrollbar spans the whole column. */}
        <div className="chat-transcript-column relative flex min-w-0 flex-1 flex-col">
        <TranscriptScroller handle={scroller} className="min-w-0 flex-1" viewportClassName={`pt-6 ${CHAT_GUTTERS}`} viewportStyle={dockPadding(dock.height)} buttonStyle={{ bottom: dock.height + 16 }} overlay={<MessageRail marks={railMarks} liveMark={liveView === null ? null : railMarkOf(presented(liveView), railAgentRefs)} inset={dock.height} onReveal={revealTurn} />}>
              <MessageScrollerContent>
                <ThreadNotice mode={mode} message={transcript.error === null ? "" : messageOf(transcript.error)} onRetry={() => void transcript.refetch()} />
                <Slot slot={UiSlot.ChatThreadBefore} ctx={slotContext} />
                {views.length === 0 && isLoaded(transcriptState) ? <Suggestions disabled={send.isPending} onPick={(text) => send.mutate({ text, files: [] })} /> : null}
                {views.length === 0 && isLoaded(transcriptState) ? <Slot slot={UiSlot.ChatThreadEmpty} ctx={slotContext} /> : null}
                {hidden === 0 ? null : (
                  <Button type="button" variant="ghost" size="sm" className="self-center" data-slot="show-earlier-turns" onClick={() => setWidened({ sessionId, size: widenedWindow(windowSize) })}>
                    {`Show earlier turns (${hidden})`}
                  </Button>
                )}
                {views.slice(hidden).map((storedView, offset) => {
                  const view = presented(storedView);
                  const index = hidden + offset;
                  return (
                  <MessageScrollerItem key={slotKey(view.turnId)} messageId={slotKey(view.turnId)}>
                    <TurnCard
                      view={view}
                      sessionId={sessionId}
                      cycles={cycles[view.turnId]}
                      isLast={index === views.length - 1}
                      traceTo={traceLinks ? pathFor(TRACE_ROUTE, { sessionId, turnId: view.turnId }) : null}
                      busy={busy}
                      editAsked={index === views.length - 1 ? editAsked : 0}
                      contextWindow={contextWindow}
                      modelName={modelName}
                      sessionType={session.data?.session.sessionType ?? null}
                      harnessName={activeHarnessName}
                      actions={{
                        onCancel: () => (isOptimistic(regen.state) || isFirstTurnId(view.turnId) ? undefined : cancel.mutate(view.turnId)),
                        onRetry: () => send.mutate({ text: view.userText, files: [] }),
                        onRegenerate: () => branchAgain(view.turnId, null),
                        onEdit: (text) => branchAgain(view.turnId, text),
                        onBranch: (messageId) => branch.mutate(messageId),
                        onShowTimeline: showTimeline,
                      }}
                    />
                  </MessageScrollerItem>
                  );
                })}
                {testMessagesSession === sessionId ? <Suspense fallback={<p role="status">Loading test messages?</p>}><TestChatMessages onClose={() => setTestMessagesSession(null)} /></Suspense> : null}
                <Slot slot={UiSlot.ChatThreadAfter} ctx={slotContext} />
              </MessageScrollerContent>
        </TranscriptScroller>
        {archived ? null : (
        <ComposerDock dockRef={dock.ref}>
          <StableComposerSlot onTestChatMessages={() => setTestMessagesSession(sessionId)} sessionId={sessionId} timelineId={activeTimeline} ask={openAskOf(open)} onAnswer={respond} sessionType={session.data?.session.sessionType ?? null} onStarted={(started) => settle(started, started.text)} onOpenSettings={() => openOverlay(Overlay.Settings)} lastTurnId={open?.turnId ?? null} onEditLast={() => setEditAsked((count) => count + 1)} contextWindow={contextWindow} labels={labels} running={running} onSend={(text, files, references) => send.mutateAsync({ text, files, references }).then(() => undefined)} onStop={() => open !== undefined && !isOptimistic(regen.state) && !isFirstTurnId(open.turnId) && cancel.mutate(open.turnId)} onViewAttachments={() => openOverlay(Overlay.Attachments)} />
        </ComposerDock>
        )}
        </div>
        <ChatAside ctx={slotContext} />
      </div>

    </section>
  );
}
