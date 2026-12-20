import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { COUNCIL_RUN_COMMAND, COUNCIL_SESSION_LABEL, COUNCIL_SESSION_TYPE } from "@agent-harness/plugin-council/Ui";

import { LoadNotice } from "@/components/LoadNotice";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Item, ItemContent, ItemDescription, ItemGroup, ItemTitle } from "@/components/ui/item";
import { Skeleton } from "@/components/ui/skeleton";
import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { loadState } from "../../client/LoadState";
import { CHAT_CONTAINER, CHAT_GUTTERS, ComposerDock, dockPadding, useDock } from "../../features/chat/ComposerDock";
import type { ModelChoice } from "../../features/chat/Settings";
import { ModelText } from "../../features/models/AiIcon";
import { MODEL_LABEL, NO_CHOICE, labelsForModel, turnSettings } from "../../features/chat/Settings";
import { useSidebarProject } from "../../features/sidebar/CurrentProject";
import { useRecentSessions } from "./useRecentSessions";
import { ComposerSlot } from "../../features/surfaces/ComposerSlot";
import { formatRelative } from "../../lib/Format";
import { hashParam } from "../../lib/Hash";
import { notifyError } from "../../lib/Toast";
import { APP_VERSION } from "../../lib/Version";
import { Link, navigate, pathFor, useHashPath } from "../../router/Router";
import { DRAFT_PANE_PARAM } from "../../features/navigation/Routes";
import { useResolvedWorkspace } from "../../features/navigation/WorkspaceNavigation";
import { usePane } from "../../features/layout/PaneContext";
import { updatePaneRef } from "../../features/layout/Layout";
import { updateLayout } from "../../features/layout/LayoutStore";
import { NEW_SESSION_PARAM, SESSIONS_ALL_ROUTE, SESSIONS_ROUTE, SESSION_ROUTE } from "./paths";
import { recentSessions } from "./Recent";
import { IDLE_SEND, runSend, startRequest } from "./SendSteps";
import type { SendStore } from "./SendSteps";
import { newId } from "@agent-harness/core/BrowserInput";
import { optimisticSession, seedSession, startOptimistic } from "./OptimisticSend";
import { recordModel } from "../../features/chat/SessionModel";
import type { ContextReference } from "../../slots/Slots";
import { dispatchTaskFolderPick, useTaskFolderPick } from "../../features/chat/TaskFolderChip";
import { TaskFolderPickEventKind } from "../../features/chat/TaskFolderChipState";
import { useCreateSession } from "./useCreateSession";
import { useFadeScroll } from "../../lib/useFadeScroll";
import type { CouncilAsk } from "../../features/council/Council";
import { councilArguments, councilRosterCommand } from "../../features/council/Council";
import { useCouncilAvailable } from "../../features/council/useCouncil";


type Recent = { readonly id: string; readonly title: string | null; readonly agentRef: string; readonly updatedAt: string; readonly labels: Readonly<Record<string, string>> };

const TestChatMessages = lazy(() => import("../../features/markdown/TestChatMessages").then(module => ({ default: module.TestChatMessages })));
const LandingView = { Recent: "recent", Preview: "preview" } as const;
type LandingView = (typeof LandingView)[keyof typeof LandingView];

export function NewSessionScreen({ draftSessionType }: { readonly draftSessionType?: string | undefined } = {}) {
  const [view, setView] = useState<LandingView>(LandingView.Recent);
  const [standaloneType, setStandaloneType] = useState<typeof COUNCIL_SESSION_TYPE | null>(null);
  const councilAvailable = useCouncilAvailable();
  const client = useClient();
  const queries = useQueryClient();
  const createSession = useCreateSession();
  const pickedFolder = useTaskFolderPick();
  const [choice, setChoice] = useState<ModelChoice>(NO_CHOICE);
  const [harness, setHarness] = useState("");
  const dock = useDock();
  const history = useFadeScroll<HTMLDivElement>({ scope: ".chat-transcript-column", style: dockPadding(dock.height) });
  const pane = usePane();
  const workspace = useResolvedWorkspace();
  const sessionType = pane.paneId === null ? standaloneType : draftSessionType === COUNCIL_SESSION_TYPE ? COUNCIL_SESSION_TYPE : null;
  const project = useSidebarProject();
  const list = useRecentSessions(project);
  const recent: Recent[] = useMemo(() => recentSessions(list.data ?? []), [list.data]);

  const path = useHashPath();
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  useEffect(() => {
    if (hashParam(NEW_SESSION_PARAM) === "1") {
      navigate(SESSIONS_ROUTE);
    }
  }, [path]);

  const setSessionType = (type: typeof COUNCIL_SESSION_TYPE | null) => {
    const { paneId } = pane;
    if (paneId !== null && workspace?.kind === "new") {
      updateLayout(workspace.scope, (doc) => updatePaneRef(doc, paneId, { draftSessionType: type ?? undefined }));
    } else {
      setStandaloneType(type);
    }
  };

  const openSession = (sessionId: string) => {
    const { paneId } = pane;
    const sessionPath = pathFor(SESSION_ROUTE, { id: sessionId });
    navigate(paneId === null ? sessionPath : `${sessionPath}?${DRAFT_PANE_PARAM}=${encodeURIComponent(paneId)}`);
  };

  const startCouncil = async (ask: CouncilAsk): Promise<void> => {
    const { id } = ask;
    const continuous = sessionType === COUNCIL_SESSION_TYPE;
    const { session } = await createSession({
      ...choice, ...(continuous ? { labels: { [COUNCIL_SESSION_LABEL]: "true" } } : { harness }), workspace: pickedFolder, idempotencyKey: id, sessionId: id,
    });
    seedSession(queries, session, project);
    const result = await client.commands.run(continuous ? councilRosterCommand(session.id, ask.roster)
      : { sessionId: session.id, command: COUNCIL_RUN_COMMAND, arguments: councilArguments(ask), confirmed: true });
    if (result.kind !== "action" || !result.ok) throw new Error(result.kind === "action" ? result.message : "Unable to start Council.");
    if (continuous) {
      await client.turns.start({ sessionId: session.id, message: ask.focus, references: [...ask.references], externalRef: id }, { idempotencyKey: id });
    } else {
      void recordModel(client, session).catch((error: unknown) => void notifyError(error));
    }
    if (active.current) {
      dispatchTaskFolderPick({ kind: TaskFolderPickEventKind.Started });
      openSession(session.id);
    }
  };

  const send = async (text: string, files: readonly File[], references?: readonly ContextReference[]): Promise<void> => {
    const sessionId = newId();
    const externalRef = newId();
    const store: SendStore = { current: IDLE_SEND };
    let made: { readonly id: string; readonly labels: Readonly<Record<string, string>> } | null = null;
    seedSession(queries, optimisticSession(sessionId, labelsForModel(choice.model, choice.reasoning)), project);
    startOptimistic({
      sessionId,
      externalRef,
      text,
      fileNames: files.map((file) => file.name),
      store,
      run: () => runSend<File>(
        store,
        {
          create: async (idempotencyKey) => {
            const created = await createSession({ ...choice, harness, workspace: pickedFolder, idempotencyKey, sessionId });
            made = created.session;
            return created.session.id;
          },
          attach: async (id, file, signal) => {
            return await client.files.attach({ sessionId: id, name: file.name }, file, { contentType: file.type === "" ? "application/octet-stream" : file.type, signal });
          },
          start: async (id, message, idempotencyKey, signal) => {
            const settings = turnSettings(labelsForModel(choice.model, choice.reasoning));
            await client.turns.start({ ...startRequest({ sessionId: id, message, references, settings }), externalRef }, { idempotencyKey, signal });
          },
        },
        files,
        text,
      ),
      onStarted: () => {
        void queries.invalidateQueries({ queryKey: keys.sessions.get(sessionId) });
        dispatchTaskFolderPick({ kind: TaskFolderPickEventKind.Started });
        if (files.length > 0) void queries.invalidateQueries({ queryKey: keys.files.all });
        if (made !== null) void recordModel(client, made).catch((error: unknown) => void notifyError(error));
      },
      onFailed: notifyError,
    });
    openSession(sessionId);
  };

  return (
    <section aria-label="New session" className={`${CHAT_CONTAINER} ${pane.paneId === null ? "main-surface routed-surface " : ""}chat-transcript-column relative flex min-w-0 flex-1 flex-col overflow-hidden`}>
      <div data-slot="new-session-scroller" ref={history.ref} onScroll={history.onScroll} {...history.attributes} className={`flex min-h-0 flex-1 flex-col overflow-y-auto pt-6 ${CHAT_GUTTERS}`} style={history.style}>
        {view === LandingView.Preview ? <Suspense fallback={<p role="status">Loading test messages?</p>}><TestChatMessages onClose={() => setView(LandingView.Recent)} /></Suspense> : (
        <div className="m-auto flex w-full max-w-xl flex-col items-center gap-8 py-6">
          <div className="flex flex-col items-center gap-1 text-center">
            <h2 className="shimmer-text text-4xl font-semibold tracking-tight sm:text-5xl">Agent Harness</h2>
            <p className="text-sm text-muted-foreground">v{APP_VERSION}</p>
          </div>

          <div className="flex w-full flex-col gap-2">
            <h3 className="text-sm font-medium text-muted-foreground">Last used</h3>
            <LoadNotice
              state={loadState(list)}
              error={list.error}
              emptyNow={recent.length === 0}
              loading={
                <div className="flex flex-col gap-2" aria-label="Loading sessions" role="status">
                  {[0, 1, 2].map((index) => (
                    <Skeleton key={index} className="h-14 w-full" />
                  ))}
                </div>
              }
              empty={
                <Empty className="border">
                  <EmptyHeader>
                    <EmptyTitle>No sessions yet</EmptyTitle>
                    <EmptyDescription>Type a message below to start the first one.</EmptyDescription>
                  </EmptyHeader>
                </Empty>
              }
            />
            <ItemGroup className="gap-2">
              {recent.map((row) => (
                <Item key={row.id} role="listitem" variant="outline" size="sm" render={<Link to={pathFor(SESSION_ROUTE, { id: row.id })} />}>
                  <ItemContent>
                    <ItemTitle>{row.title ?? "Untitled session"}</ItemTitle>
                    <ItemDescription>
                      {row.agentRef}
                      {row.labels[MODEL_LABEL] === undefined ? null : <> / <ModelText address={row.labels[MODEL_LABEL]} className="align-middle" /></>} /{" "}
                      <time dateTime={row.updatedAt} title={new Date(row.updatedAt).toLocaleString()}>
                        {formatRelative(row.updatedAt)}
                      </time>
                    </ItemDescription>
                  </ItemContent>
                </Item>
              ))}
            </ItemGroup>
            <Link to={SESSIONS_ALL_ROUTE} className="self-end text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">
              All sessions
            </Link>
          </div>
        </div>
        )}
      </div>
      <ComposerDock dockRef={dock.ref}>
        {councilAvailable ? <div role="group" aria-label="Session type" className="mb-2 flex gap-1">
          <Button type="button" size="sm" variant={sessionType === null ? "secondary" : "ghost"} aria-pressed={sessionType === null} onClick={() => setSessionType(null)}>Chat</Button>
          <Button type="button" size="sm" variant={sessionType !== null ? "secondary" : "ghost"} aria-pressed={sessionType !== null} onClick={() => setSessionType(COUNCIL_SESSION_TYPE)}>Council</Button>
        </div> : null}
        <ComposerSlot onTestChatMessages={() => setView(LandingView.Preview)} sessionId={null} sessionType={sessionType} projectId={project} labels={undefined} running={false} autoFocus draftModel={{ value: choice, onChange: setChoice }} draftHarness={{ value: harness, onChange: setHarness }} onSend={send} onFirstCouncil={startCouncil} />
      </ComposerDock>
    </section>
  );
}
