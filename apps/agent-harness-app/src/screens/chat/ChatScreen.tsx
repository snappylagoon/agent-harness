import "./chat-chrome.css";

import { PendingEventKind, PendingSessionKind, dispatchPending, usePendingSession } from "../../features/chat/PendingSession";
import { firstTurnView, hasUserMessage, isFirstTurnId, slotOf, storedFirst, withFirstText } from "../../features/chat/FirstTurn";
import {
  OptimisticSendEventKind,
  OptimisticSendKind,
  isOptimisticTurnId,
  optimisticSendIdle,
  optimisticSendView,
  optimisticSlotOf,
  optimisticTurnId,
  reduceOptimisticSend,
} from "../../features/chat/OptimisticTurn";
import { PendingChat } from "./PendingChat";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArchiveIcon } from "lucide-react";
import { Fragment, lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { MessageScrollerContent, MessageScrollerItem } from "@/components/ui/message-scroller";
import { TranscriptScroller } from "../../features/chat/TranscriptScroller";
import type { TranscriptScrollerHandle } from "../../features/chat/TranscriptScroller";
import { MessageRail } from "../../features/chat/MessageRailView";
import { railMarkOf, railMarksOf } from "../../features/chat/MessageRail";
import { useSubagentsOfRoot } from "../../features/subagents/useSubagents";
import { emptyLiveTurn, type LiveTurn, type FeedLine } from "../../feed/Reducer";
import { useClient } from "../../client/ClientProvider";
import { isLoaded, loadState } from "../../client/LoadState";
import { keys } from "../../client/Query";
import { isTerminal } from "../../feed/TurnStage";
import { viewOfLive, withStoredContext } from "../../feed/TurnView";
import type { TurnView } from "../../feed/TurnView";
import { actionsOff, modeOf, mutationOf } from "./ChatMode";
import { MEASURED_TURNS, TRANSCRIPT_WINDOW, cacheCompletion, hiddenTurns, refreshTranscript, viewOfStored, widenedWindow } from "../../features/chat/Transcript";
import { useOlderTurns } from "../../features/chat/useOlderTurns";
import type { Transcript } from "../../features/chat/Transcript";
import { Overlay, OverlayEventType, reduceOverlay } from "./Overlay";
import { ChatAside } from "./ChatAside";
import { ThreadNotice } from "./ThreadNotice";
import { useAnswer } from "../../features/approvals/Approvals";
import { contextWindowOfSession, syncLiveContext } from "../../features/chat/ContextWindow";
import { StableComposerSlot } from "../../features/surfaces/StableComposerSlot";
import { boxKey, boxSendStore } from "../../modules/ComposerApi";
import { runSend, startRequest, steerFallbackNotice, steerRequest } from "../../features/chat/SendSteps";
import type { AskAnswer } from "../../features/chat/ComposerContextMenu";
import { AskKind, openAskOf } from "../../features/chat/ComposerContextMenuAsk";
import type { OpenAsk } from "../../features/chat/ComposerContextMenuAsk";
import { CHAT_CONTAINER, CHAT_GUTTERS, ComposerDock, dockPadding, useDock } from "../../features/chat/ComposerDock";
import { useOfferings } from "../../features/models/Offerings";
import { MODEL_LABEL, turnSettings } from "../../features/chat/Settings";
import { Suggestions } from "../../features/chat/Suggestions";
import { useMarkSeen } from "../../features/chat/useMarkSeen";
import { useManualCompacting } from "../../features/chat/CompactingStore";
import { CompactingDivider } from "../../features/chat/Separators";
import { ChangeWindow } from "../../features/changes/useTurnChanges";
import { TurnCard } from "../../features/chat/TurnCard";
import { CouncilTranscriptRows, pendingCouncilQuestion, useCouncilTranscript } from "../../features/council/CouncilTranscript";
import { councilKeys } from "../../features/council/useCouncil";
import { COUNCIL_REPLY_COMMAND, COUNCIL_SESSION_TYPE, isCouncilConversation } from "../../features/council/CouncilBindings";
import { effectiveHarness, harnessLabel } from "../../features/chat/HarnessSelectorModel";
import { INHERIT_HARNESS } from "../../features/sessions/HarnessChoices";
import { useHarnessModels } from "../../features/models/UseHarnessModels";
import { useHarnessStatus } from "../../features/settings/UseHarnessStatus";
import { useFollow } from "../../features/chat/useFollow";
import { RegenEventKind, RegenKind, isOptimistic, pendingView, requestShown, seededThread, slotKeyOf } from "../../features/chat/RegenBranch";
import type { RegenRequest } from "../../features/chat/RegenBranch";
import { useRegenBranch } from "../../features/chat/useRegenBranch";
import { useSessionWatch } from "../../features/chat/useSessionWatch";
import { hasSentMessage, sentTargetOf, type SentTarget } from "../../features/chat/SendScroll";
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
import { notifyError, notifyInfo } from "../../lib/Toast";
import { probeRender } from "../../lib/RenderProbe";
import { navigate, pathFor } from "../../router/Router";
import { Tip, TooltipGroup } from "../../features/sidebar/Tip";
import { Slot } from "../../slots/Slot";
import { SendDelivery, UiSlot } from "../../slots/Slots";
import type { ContextReference } from "../../slots/Slots";
import { SESSION_ROUTE } from "../sessions/paths";
import { TRACE_ROUTE } from "../traces/paths";

const WATCH_BATCH_MS = 250;


type Outgoing = { readonly text: string; readonly files: readonly File[]; readonly references?: readonly ContextReference[] | undefined; readonly delivery?: SendDelivery | undefined };
type SendScope = { readonly sessionId: string; readonly timelineId: string | null };
type PendingScroll = { readonly scope: SendScope; readonly target: SentTarget };

type ChatViewProps = { sessionId: string; visible?: boolean; embedded?: boolean; workspaceId?: string | null; onShowChat?: () => void; shortcut?: boolean };
type FirstSend = { readonly sessionId: string; readonly text: string; readonly externalRef: string };

export function ChatView(props: ChatViewProps) {
  const pending = usePendingSession(props.sessionId);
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
  const scroller = useRef<TranscriptScrollerHandle | null>(null);
  const shownSession = useRef(sessionId);
  useEffect(() => {
    if (shownSession.current === sessionId) return;
    shownSession.current = sessionId;
    scroller.current?.cancel();
  }, [sessionId]);
  const [editAsked, setEditAsked] = useState(0);
  const sessionActions = useSessionActions();
  const traceLinks = useFlag("traceLinks");
  const follower = useFollow(client, sessionId, visible);
  const regen = useRegenBranch();
  const regenNonce = useRef(0);
  const councilFlush = useRef<(() => Promise<boolean>) | null>(null);
  const answer = useAnswer();
  const offerings = useOfferings();
  const dock = useDock();

  const session = useQuery({ queryKey: keys.sessions.get(sessionId), queryFn: () => client.sessions.get({ sessionId }) });
  const timelines = useQuery({ queryKey: keys.sessions.timelines(sessionId), queryFn: () => client.sessions.timelines({ sessionId }) });
  const activeTimeline = timelineId ?? session.data?.session.activeTimelineId ?? null;
  const councilRows = useCouncilTranscript(sessionId, activeTimeline);
  const councilQuestion = pendingCouncilQuestion(councilRows);
  const threadKey = keys.sessions.thread(sessionId, timelineId);
  const transcript = useQuery({
    queryKey: threadKey,
    enabled: visible && !isOptimistic(regen.state),
    queryFn: async ({ signal }) => refreshTranscript(client, sessionId, timelineId, () => queries.getQueryData<Transcript>(threadKey), signal),
  });

  const branches = timelines.data?.items ?? [];
  // Only siblings need a metadata read. Align each page by depth, including
  // the predecessor ID for deciding whether the first visible turn is a fork.
  const loaded = transcript.data?.items ?? [];
  const firstDepth = loaded[0]?.turn.depth ?? 1;
  const pages = branches.filter(branch => branch.id !== activeTimeline).flatMap(branch =>
    Array.from({ length: Math.ceil(loaded.length / TRANSCRIPT_WINDOW) }, (_, index) => {
      const offset = index * TRANSCRIPT_WINDOW;
      return { id: branch.id, cursor: String(firstDepth + offset - 1), limit: Math.min(TRANSCRIPT_WINDOW, loaded.length - offset) };
    }));
  const branchTurns = useQueries({
    queries: pages.map(({ id, cursor, limit }) => ({
      queryKey: [...keys.sessions.turns(sessionId, id), cursor, limit],
      enabled: visible && activeTimeline !== null,
      queryFn: ({ signal }: { signal: AbortSignal }) => client.turns.list({ sessionId, timelineId: id, cursor, limit }, { signal }),
    })),
  });
  const turnsStamp = branchTurns.map((result) => result.dataUpdatedAt).join(",");
  const cycles = useMemo(() => {
    if (activeTimeline === null || branches.length < 2) return {};
    const byTimeline: Record<string, string[]> = {};
    const add = (id: string, turn: { depth: number; id: string; parentTurnId: string | null }) => {
      const ids = byTimeline[id] ??= [];
      if (turn.depth === firstDepth && turn.parentTurnId !== null) ids[0] = turn.parentTurnId;
      ids[turn.depth - firstDepth + 1] = turn.id;
    };
    loaded.forEach(({ turn }) => add(activeTimeline, turn));
    pages.forEach(({ id }, index) => branchTurns[index]?.data?.items.forEach(turn => add(id, turn)));
    return cyclesOf(branches, byTimeline, activeTimeline);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timelines.data, transcript.data, activeTimeline, turnsStamp]);

  const labels = session.data?.session.labels;
  const settings = turnSettings(labels);
  const harnessStatus = useHarnessStatus();
  const sessionSettings = useQuery({ queryKey: keys.sessions.settings(sessionId), queryFn: () => client.sessions.settings.get({ sessionId }), retry: false });
  const activeHarness = effectiveHarness(sessionSettings.data?.settings.effective);
  const harnessModels = useHarnessModels(activeHarness !== INHERIT_HARNESS);
  const contextWindow = contextWindowOfSession({
    model: labels?.[MODEL_LABEL] ?? "",
    harness: activeHarness,
    offering: offerings.data?.find((offering) => offering.address === labels?.[MODEL_LABEL]),
    harnessModels: harnessModels.data?.harnesses,
  });
  const contextRoute = labels?.[MODEL_LABEL] ?? "";
  const activeHarnessName = activeHarness === INHERIT_HARNESS ? null : harnessLabel(activeHarness, harnessStatus.data?.harnesses ?? []).name;

  const refresh = async (): Promise<void> => {
    await Promise.all(keys.sessions.boundaryOf(sessionId).map((queryKey) => queries.invalidateQueries({ queryKey })));
  };
  // Keep the optimistic feed row visible until the persisted tip is cached.
  // The terminal bus event handles usage, attention and approvals separately.
  const settleThread = (final?: LiveTurn): void => {
    if (final?.ended && !final.gap && final.turnId !== null) {
      const view = viewOfLive(final, final.turnId);
      queries.setQueryData<Transcript>(threadKey, current => current && cacheCompletion(current, view));
    }
    void queries.invalidateQueries({ queryKey: threadKey, exact: true });
  };

  const watchTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(watchTimer.current), []);
  useSessionWatch(client, sessionId, (change) => {
    if (change !== undefined && !(change.kind === "turn" && change.change === "started")) return;
    watchTimer.current ??= setTimeout(() => {
      watchTimer.current = undefined;
      void refresh();
    }, WATCH_BATCH_MS);
  });

  const settleQueue = (): void => {
    if ((queries.getQueryData<{ items: readonly unknown[] }>(keys.sessions.queue(sessionId))?.items.length ?? 0) > 0) {
      setTimeout(settleThread, 700);
    }
  };

  const refreshContext = (turnId: string, event: FeedLine["e"]): void => {
    syncLiveContext(queries, sessionId, turnId, event);
  };

  const watch = (turnId: string, userText: string, timelineId: string | null = null): void => {
    follower.follow(
      turnId,
      userText,
      final => {
        settleThread(final);
        settleQueue();
      },
      () => void refresh(),
      refreshContext,
      timelineId,
    );
  };

  const settle = (started: { readonly turn: { readonly id: string; readonly originTimelineId?: string | null } | null }, text: string): void => {
    if (started.turn !== null) {
      watch(started.turn.id, text, started.turn.originTimelineId ?? null);
    }
    void refresh();
  };

  const sendScope = useMemo((): SendScope => ({ sessionId, timelineId: activeTimeline }), [sessionId, activeTimeline]);
  const [pendingScrolls, setPendingScrolls] = useState<readonly PendingScroll[]>([]);
  const [reserved, setReserved] = useState<readonly SendScope[]>([]);
  const [optimisticSend, dispatchOptimisticSend] = useReducer(reduceOptimisticSend, optimisticSendIdle);
  const sendNonce = useRef(0);
  const scrollAfterSend = (scope: SendScope, turnId: string | null, messageId?: string | null): void => {
    const target = sentTargetOf(turnId, messageId);
    if (target === null) return;
    if (turnId !== null) setReserved((current) => [...current.filter((one) => !(one.sessionId === scope.sessionId && one.timelineId === scope.timelineId)), scope]);
    setPendingScrolls((current) => [...current, { scope, target }]);
  };
  const send = useMutation({
    mutationFn: async ({ text, files, references, delivery }: Outgoing) => {
      const nonce = (sendNonce.current += 1);
      const showOptimistic = delivery !== SendDelivery.Steer;
      const scope = sendScope;
      if (showOptimistic) {
        dispatchOptimisticSend({ type: OptimisticSendEventKind.Submit, nonce, sessionId, timelineId: activeTimeline, text, startedAt: Date.now() });
        scrollAfterSend(scope, optimisticTurnId(nonce));
      }
      const result: { value: Awaited<ReturnType<typeof client.turns.start>> | null } = { value: null };
      try {
        await runSend(boxSendStore(boxKey(sessionId)), {
          create: async () => sessionId,
          attach: (id, file, signal) => client.files.attach({ sessionId: id, name: file.name }, file, { contentType: file.type === "" ? "application/octet-stream" : file.type, signal }),
          start: async (id, message, idempotencyKey, signal) => {
            const input = { sessionId: id, message, references, timelineId: activeTimeline, settings };
            result.value = delivery === SendDelivery.Steer ? await client.turns.steer(steerRequest(input), { idempotencyKey, signal }) : await client.turns.start(startRequest(input), { idempotencyKey, signal });
          },
        }, files, text);
        if (result.value === null) throw new Error("This session already has a send in flight.");
        return { started: result.value, scope, nonce, showOptimistic };
      } catch (error) {
        if (showOptimistic) {
          dispatchOptimisticSend({ type: OptimisticSendEventKind.Failed, nonce });
          setPendingScrolls(current => current.filter(entry => entry.target.id !== optimisticTurnId(nonce)));
        }
        throw error;
      }
    },
    onSuccess: ({ started, scope, nonce, showOptimistic }, { text, delivery }) => {
      const notice = delivery === SendDelivery.Steer ? steerFallbackNotice(started) : null;
      if (notice !== null) notifyInfo(notice);
      if (showOptimistic) {
        if (started.turn !== null) {
          dispatchOptimisticSend({ type: OptimisticSendEventKind.Accepted, nonce, turnId: started.turn.id, timelineId: started.turn.originTimelineId ?? null });
        } else {
          dispatchOptimisticSend({ type: OptimisticSendEventKind.Settled, nonce });
        }
        // Confirmation replaces the temporary row. A consumed scroll must not restart.
        const target = sentTargetOf(started.turn?.id ?? null, started.request.content.id);
        setPendingScrolls(current => current.flatMap(entry =>
          entry.target.id !== optimisticTurnId(nonce) ? [entry] : target === null ? [] : [{ scope, target }],
        ));
      } else {
        scrollAfterSend(scope, started.turn?.id ?? null, started.request.content.id);
      }
      settle(started, text);
    },
    onError: notifyError,
    onSettled: (_result, _error, { files }) => files.length === 0 ? undefined : queries.invalidateQueries({ queryKey: keys.files.all }),
  });

  const showTimeline = useCallback((id: string | null): void => {
    regen.send({ type: RegenEventKind.Navigated });
    setTimelineId(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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
    const base = { sessionId, turnId, timelineId: current.timeline.id, newTimelineId: request.timelineId, externalRef: request.externalRef, ...(settings === undefined ? {} : { settings }) };
    const call = (async () => {
      if (!(await (councilFlush.current?.() ?? true))) throw new Error("Save the Council members before regenerating.");
      return text === null ? await client.sessions.regenerate(base) : await client.sessions.editAndRegenerate({ ...base, message: text });
    })();
    call.then(
      (result) => {
        const next = regen.send({ type: RegenEventKind.Accepted, nonce: request.nonce, turnId: result.turn.id, timelineId: result.timeline.id });
        if (next.kind !== RegenKind.Confirmed || next.nonce !== request.nonce) {
          void queries.invalidateQueries({ queryKey: keys.sessions.timelines(sessionId) });
          return;
        }
        if (result.timeline.id !== request.timelineId) {
          queries.setQueryData(keys.sessions.thread(sessionId, result.timeline.id), { ...seeded, timeline: result.timeline });
          setTimelineId(result.timeline.id);
        }
        watch(result.turn.id, userText, result.timeline.id);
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

  const last = stored[stored.length - 1];
  useEffect(() => {
    const id = follower.turnId;
    if (id !== null && stored.some(view => view.turnId === id && isTerminal(view.state))) follower.clear(id);
  }, [stored, follower.turnId, follower.clear]);

  useEffect(() => {
    if (visible && last !== undefined && !isTerminal(last.state) && follower.turnId === null) {
      const opened = transcript.data?.items[transcript.data.items.length - 1]?.turn;
      follower.follow(
        last.turnId,
        last.userText,
        final => {
          settleThread(final);
          settleQueue();
        },
        () => void refresh(),
        refreshContext,
        opened?.originTimelineId ?? null,
        { cursor: opened?.lastAppliedSeq ?? 0, view: last },
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, last?.turnId, last?.state, follower.turnId]);

  // A turn streaming into another timeline is not part of the one shown: it appears when that timeline is shown.
  const shownTimeline = transcript.data?.timeline.id ?? activeTimeline;
  const liveHere = follower.timelineId === null || shownTimeline === null || follower.timelineId === shownTimeline;
  const liveElsewhere = follower.live === null || liveHere ? null : follower.timelineId;
  const liveId = follower.live === null || follower.holding || !liveHere ? null : follower.turnId;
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

  const threadViews: TurnView[] = useMemo(() => {
    const optimistic = requestShown(regen.state);
    if (optimistic === null || transcript.data?.items.some((item) => item.turn.externalRef === optimistic.externalRef)) {
      return merged;
    }
    const base = queries.getQueryData<Transcript>(keys.sessions.thread(sessionId, optimistic.baseTimelineId))?.items.find((item) => item.turn.id === optimistic.targetTurnId);
    return [...merged, pendingView(optimistic, base === undefined ? null : viewOfStored(base))];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [merged, regen.state, transcript.data]);

  const firstRef = useRef<string | null>(null);
  if (first !== null) firstRef.current = first.externalRef;
  const heldFirst = useMemo(() => firstRef.current === null ? null : storedFirst(transcript.data?.items, firstRef.current), [transcript.data, first?.externalRef]);
  const firstAt = useMemo(() => heldFirst === null ? -1 : threadViews.findIndex((view) => view.turnId === heldFirst.id), [threadViews, heldFirst]);
  const optimisticMatchesTimeline = (entry: Extract<typeof optimisticSend, { readonly kind: typeof OptimisticSendKind.Sending | typeof OptimisticSendKind.Confirmed }>): boolean =>
    entry.sessionId === sessionId && (entry.timelineId === null || shownTimeline === null || entry.timelineId === shownTimeline);
  const activeOptimistic = optimisticSend.kind === OptimisticSendKind.Sending && optimisticMatchesTimeline(optimisticSend) ? optimisticSend : null;
  const confirmedOptimistic = optimisticSend.kind === OptimisticSendKind.Confirmed && optimisticMatchesTimeline(optimisticSend) ? optimisticSend : null;
  const views: TurnView[] = useMemo(() => {
    let list: TurnView[];
    if (first === null) list = threadViews;
    else if (firstAt < 0) list = [...threadViews, firstTurnView(first.externalRef, first.text)];
    else list = threadViews.map((view, at) => (at === firstAt ? withFirstText(view, first.text) : view));
    if (activeOptimistic !== null) return [...list, optimisticSendView(activeOptimistic)];
    return list;
  }, [threadViews, first, firstAt, activeOptimistic]);
  const firstView = firstAt >= 0 ? threadViews[firstAt] : undefined;
  const firstHasMessage = firstView !== undefined && hasUserMessage(liveView?.turnId === firstView.turnId ? liveView : firstView);
  useEffect(() => {
    if (first !== null && firstHasMessage) dispatchPending({ kind: PendingEventKind.Confirmed, sessionId, externalRef: first.externalRef });
  }, [first, firstHasMessage, sessionId]);
  useEffect(() => {
    if (confirmedOptimistic !== null && liveId !== confirmedOptimistic.turnId && stored.some((view) => view.turnId === confirmedOptimistic.turnId && isTerminal(view.state))) {
      dispatchOptimisticSend({ type: OptimisticSendEventKind.Settled, nonce: confirmedOptimistic.nonce });
    }
  }, [confirmedOptimistic, liveId, stored]);
  const presented = (view: TurnView): TurnView => {
    const current = liveView?.turnId === view.turnId ? liveView : view;
    if (first !== null && heldFirst?.id === current.turnId) return withFirstText(current, first.text);
    if (confirmedOptimistic !== null && confirmedOptimistic.turnId === current.turnId) return withFirstText(current, confirmedOptimistic.text);
    return current;
  };
  const slotKey = useCallback(
    (turnId: string): string => slotOf(turnId, firstRef.current, heldFirst?.id ?? null) ?? optimisticSlotOf(optimisticSend, turnId) ?? slotKeyOf(regen.state, turnId),
    [first, heldFirst, optimisticSend, regen.state],
  );

  const modelName = useCallback((address: string): string => offerings.data?.find((offering) => offering.address === address)?.name ?? address, [offerings.data]);

  const [widened, setWidened] = useState<{ readonly sessionId: string; readonly size: number }>({ sessionId, size: TRANSCRIPT_WINDOW });
  const windowSize = widened.sessionId === sessionId ? widened.size : TRANSCRIPT_WINDOW;
  const hidden = hiddenTurns(views.length, windowSize);
  const older = useOlderTurns(client, sessionId, timelineId, threadKey, transcript.data);
  const showEarlier = async (): Promise<boolean> => {
    if (hidden === 0 && !await older.load()) return false;
    setWidened({ sessionId, size: widenedWindow(windowSize) });
    return true;
  };
  const readyScrolls = useMemo(() => {
    if (pendingScrolls.length === 0) return [];
    const rendered = views.slice(hidden).map((view) => liveView?.turnId === view.turnId ? liveView : view);
    const liveWithUser = liveId ?? (activeOptimistic === null ? null : optimisticTurnId(activeOptimistic.nonce));
    return pendingScrolls.filter(({ scope, target }) =>
      scope === sendScope && visible && hasSentMessage(target, rendered, stored, liveWithUser),
    );
  }, [pendingScrolls, sendScope, visible, views, hidden, stored, liveView, liveId, activeOptimistic]);
  useLayoutEffect(() => {
    if (readyScrolls.length > 0) scroller.current?.scrollToSent();
    if (readyScrolls.length > 0 || pendingScrolls.some(({ scope }) => scope !== sendScope)) {
      setPendingScrolls((current) => current.filter((entry) => entry.scope === sendScope && !readyScrolls.includes(entry)));
    }
  }, [pendingScrolls, sendScope, readyScrolls]);
  const railSubagents = useSubagentsOfRoot(sessionId).query.data;
  const railAgentRefs = useMemo(() => new Map(railSubagents?.map(item => [item.id, item.agentRef]) ?? []), [railSubagents]);
  const railMarks = useMemo(() => { probeRender("transcript-rail"); return railMarksOf(views, railAgentRefs); }, [views, railAgentRefs]);
  const revealTurn = (turnId: string): void => {
    const at = views.findIndex((view) => view.turnId === turnId);
    if (at >= 0 && at < hidden) setWidened({ sessionId, size: views.length - at });
  };

  const changeWindows = useMemo(() => {
    const groups: string[][] = [];
    if (visible) {
      for (let at = hidden; at < views.length; at += TRANSCRIPT_WINDOW) {
        groups.push(views.slice(at, at + TRANSCRIPT_WINDOW).map(view => view.turnId));
      }
    }
    return groups;
  }, [visible, hidden, views]);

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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [turnAsk, sessionId, transcript.isSuccess, views, hidden]);

  const lastView = views[views.length - 1];
  const open = lastView === undefined ? undefined : presented(lastView);
  const running = open !== undefined && open.live;
  const manuallyCompacting = useManualCompacting(sessionId);
  useMarkSeen(sessionId, running);
  const archived = session.data !== undefined && isArchived(session.data.session);
  const transcriptState = loadState(transcript);
  const mutation = mutationOf({ send: send.isPending, regenerate: false, answer: answer.isPending, cancel: cancel.isPending, branch: branch.isPending });
  const mode = modeOf({ transcript: transcriptState, hasTurns: views.length > 0, archived, running, mutation });
  const busy = actionsOff(mode);

  const respond = async (ask: OpenAsk, reply: AskAnswer): Promise<void> => {
    if (councilQuestion?.ask.askId === ask.askId && reply.kind === AskKind.Question) {
      const { runId, question } = councilQuestion;
      const result = await client.commands.run({ sessionId, command: COUNCIL_REPLY_COMMAND, arguments: {
        run: runId, question: question.id,
        ...(question.form === undefined ? { text: reply.replies[0]?.custom ?? "" } : { replies: JSON.stringify(reply.replies) }),
      } });
      if (result.kind !== "action" || !result.ok) throw new Error(result.kind === "action" ? result.message : "The Council reply could not be sent.");
      await queries.invalidateQueries({ queryKey: councilKeys.runs(sessionId) });
      return;
    }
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

  const slotContext = { sessionId, sessionType: session.data?.session.sessionType ?? null, route: "chat" };
  return (
    <section aria-label="Chat panel" className={`${CHAT_CONTAINER} relative flex min-w-0 flex-1 flex-col overflow-hidden`}>
      {

}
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
        { }
        <div className="chat-transcript-column relative flex min-w-0 flex-1 flex-col">
        <TranscriptScroller firstTurnId={views[hidden]?.turnId} onEarlier={hidden > 0 || older.more ? showEarlier : undefined} sending={readyScrolls.length > 0} handle={scroller} ready={isLoaded(transcriptState)} arrived={isLoaded(transcriptState)} className="min-w-0 flex-1" viewportClassName={`pt-6 ${CHAT_GUTTERS}`} viewportStyle={dockPadding(dock.height)} buttonStyle={{ bottom: dock.height + 16 }} overlay={<MessageRail marks={railMarks} liveMark={liveView === null ? null : railMarkOf(presented(liveView), railAgentRefs)} inset={dock.height} messageIdOf={slotKey} onReveal={revealTurn} />}>
              <MessageScrollerContent>
                <ThreadNotice mode={mode} message={transcript.error === null ? "" : messageOf(transcript.error)} onRetry={() => void transcript.refetch()} />
                <Slot slot={UiSlot.ChatThreadBefore} ctx={slotContext} />
                {views.length === 0 && isLoaded(transcriptState) ? <Suggestions disabled={send.isPending} onPick={(text) => send.mutate({ text, files: [] })} /> : null}
                {views.length === 0 && isLoaded(transcriptState) ? <Slot slot={UiSlot.ChatThreadEmpty} ctx={slotContext} /> : null}
                {hidden === 0 && !older.more ? null : (
                  <Button type="button" variant="ghost" size="sm" className="self-center" data-slot="show-earlier-turns" disabled={hidden === 0 && older.loading} onClick={() => scroller.current?.showEarlier()}>
                    {hidden === 0 && older.loading ? "Loading earlier turns…" : `Show earlier turns${hidden > 0 ? ` (${hidden}${older.more ? "+" : ""})` : ""}`}
                  </Button>
                )}
                {hidden === 0 && !older.more ? <CouncilTranscriptRows rows={councilRows.get(null)} sessionId={sessionId} /> : null}
                {views.slice(hidden).map((storedView, offset) => {
                  const view = presented(storedView);
                  const index = hidden + offset;
                  const councilActivity = councilRows.get(view.turnId);
                  const councilRun = councilActivity?.find(({ kind }) => kind === "started")?.run;
                  return (
                  <Fragment key={slotKey(view.turnId)}>
                  <MessageScrollerItem messageId={slotKey(view.turnId)} measured={index >= views.length - MEASURED_TURNS}>
                    <ChangeWindow.Provider value={changeWindows[Math.floor(offset / TRANSCRIPT_WINDOW)] ?? []}>
                      <TurnCard
                        view={view}
                        sessionId={sessionId}
                        cycles={cycles[view.turnId]}
                        isLast={index === views.length - 1}
                        reserve={index === views.length - 1 && reserved.some((one) => one.sessionId === sendScope.sessionId && one.timelineId === sendScope.timelineId)}
                        traceTo={traceLinks ? pathFor(TRACE_ROUTE, { sessionId, turnId: view.turnId }) : null}
                        busy={busy}
                        editAsked={index === views.length - 1 ? editAsked : 0}
                        contextWindow={contextWindow}
                        modelName={modelName}
                        sessionType={session.data?.session.sessionType ?? null}
                        harnessName={activeHarnessName}
                        councilRun={councilRun ?? (view.live && view.parts.length === 0 && session.data !== undefined
                          && isCouncilConversation(session.data.session) ? null : undefined)}
                        beforeAnswer={councilActivity?.length ? <CouncilTranscriptRows rows={councilActivity} sessionId={sessionId} inline /> : undefined}
                        actions={{
                          onCancel: () => (isOptimistic(regen.state) || isFirstTurnId(view.turnId) || isOptimisticTurnId(view.turnId) ? undefined : cancel.mutate(view.turnId)),
                          onRegenerate: () => branchAgain(view.turnId, null),
                          onEdit: (text) => branchAgain(view.turnId, text),
                          onBranch: (messageId) => branch.mutate(messageId),
                          onShowTimeline: showTimeline,
                        }}
                      />
                    </ChangeWindow.Provider>
                  </MessageScrollerItem>
                  </Fragment>
                  );
                })}
                {manuallyCompacting ? <CompactingDivider /> : null}
                {liveElsewhere === null ? null : (
                  <div role="status" className="flex flex-wrap items-center justify-center gap-1 text-xs text-muted-foreground">
                    A reply is still running in another version.
                    <Button type="button" variant="link" size="xs" onClick={() => showTimeline(liveElsewhere)}>
                      Show it
                    </Button>
                  </div>
                )}
                {testMessagesSession === sessionId ? <Suspense fallback={<p role="status">Loading test messages?</p>}><TestChatMessages onClose={() => setTestMessagesSession(null)} /></Suspense> : null}
                <Slot slot={UiSlot.ChatThreadAfter} ctx={slotContext} />
              </MessageScrollerContent>
        </TranscriptScroller>
        {archived ? null : (
        <ComposerDock dockRef={dock.ref}>
          <StableComposerSlot councilFlush={councilFlush} onTestChatMessages={() => setTestMessagesSession(sessionId)} sessionId={sessionId} timelineId={activeTimeline} ask={openAskOf(open) ?? councilQuestion?.ask ?? null} onAnswer={respond} sessionType={session.data === undefined ? null : isCouncilConversation(session.data.session) ? COUNCIL_SESSION_TYPE : session.data.session.sessionType} onStarted={(started) => {
            scrollAfterSend(sendScope, started.turn?.id ?? null);
            settle(started, started.text);
          }} onOpenSettings={() => openOverlay(Overlay.Settings)} lastTurnId={open?.turnId ?? null} onEditLast={() => setEditAsked((count) => count + 1)} contextWindow={contextWindow} contextRoute={contextRoute} labels={labels} running={running} onSend={(text, files, references, delivery) => send.mutateAsync({ text, files, references, delivery }).then(() => undefined)} onStop={() => open !== undefined && !isOptimistic(regen.state) && !isFirstTurnId(open.turnId) && !isOptimisticTurnId(open.turnId) && cancel.mutate(open.turnId)} onViewAttachments={() => openOverlay(Overlay.Attachments)} />
        </ComposerDock>
        )}
        </div>
        <ChatAside ctx={slotContext} />
      </div>

    </section>
  );
}
