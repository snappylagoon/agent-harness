import type { SessionActivity } from "@agent-harness/protocol";
import { ActivityIcon, GripVerticalIcon } from "lucide-react";
import type { DragEvent, ReactNode } from "react";
import { createContext, useContext, useMemo } from "react";

import { Skeleton } from "@/components/ui/skeleton";
import { assertNever } from "@agent-harness/client-sdk";
import { cn } from "cn";
import { LoadState, loadState } from "../../client/LoadState";
import { Link, navigate, pathFor } from "../../router/Router";
import { SESSIONS_ROUTE, SESSION_ROUTE } from "../../screens/sessions/paths";
import { useSessionActivity } from "../activity/useActivity";
import type { ActivityMap } from "../activity/useActivity";
import { useWaiting } from "../approvals/Approvals";
import { NeedsYou } from "../attention/NeedsYou";
import { SESSION_DRAG_MIME } from "../layout/Constants";
import { useRootScope } from "../sessions/RootSession";
import { useFocusedChatSession, useResolvedWorkspace } from "../navigation/WorkspaceNavigation";
import { GLOBAL_WORKSPACE, panePath } from "../navigation/Routes";
import type { SessionMenuRow } from "../sessions/SessionMenu";
import { useSessionMenu } from "../sessions/SessionMenu";
import { useFlag } from "../settings/Flags";
import type { SessionRow } from "./Grouping";
import type { AttentionItem } from "./Grouping";
import { groupSessions, rowIndicatorOf, sessionTitle } from "./Grouping";
import { useAttentionTiers } from "./AttentionTiers";
import { setStatusLabels, useStatusLabels } from "./StatusLabels";
import { NestedChildren, useNestedDisclosure } from "./NestedChildren";
import { useRowActionRunner } from "./RowActions";
import { RowContextMenu } from "./RowContextMenu";
import { REVEAL_CELL, REVEAL_ROW, useRowReveal } from "./RowReveal";
import type { RowAction } from "./RowMenu";
import { rowActions, rowKind } from "./RowMenu";
import { useSessionPins } from "./SessionPins";
import type { PinDragRowProps } from "./SessionPinDrag";
import { useSessionPinDrag } from "./SessionPinDrag";
import { useScopedSessions } from "./ScopedSessions";
import { Tip, TooltipGroup } from "./Tip";
import { useSessionCheckouts } from "../workspaces/ProjectCheckouts";
import type { Checkout } from "../workspaces/ProjectCheckouts";
import { SessionRowDetails, SessionRowTitle } from "./SessionRow";
import { usePrefetchTranscript } from "../chat/usePrefetchTranscript";
import { showGitHistory } from "../surfaces/RightSidebarState";


export function StatusLabelsButton() {
  const visible = useStatusLabels();
  return (
    <Tip label="Show status labels" side="right">
      <button type="button" aria-label="Show status labels" aria-pressed={visible} onClick={() => setStatusLabels(!visible)} className="inline-flex size-(--chrome-control-height) shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-sidebar-ring/50 aria-pressed:bg-sidebar-accent aria-pressed:text-foreground">
        <ActivityIcon className="size-4" aria-hidden="true" />
      </button>
    </Tip>
  );
}

function useRowDrag(sessionId: string): { draggable?: true; onDragStart?: (event: DragEvent<HTMLElement>) => void } {
  const dock = useFlag("dockEnabled");
  return dock ? { draggable: true, onDragStart: (event) => { event.dataTransfer.setData(SESSION_DRAG_MIME, sessionId); event.dataTransfer.effectAllowed = "copyMove"; } } : {};
}

const PressRow = createContext<() => void>(() => undefined);

const SESSION_LINK = "block pt-1 outline-none after:absolute after:inset-y-0 after:-inset-x-1 after:z-[1] after:rounded-lg focus-visible:after:ring-3 focus-visible:after:ring-sidebar-ring/50";

const SESSION_ROW = "rounded-lg px-1 hover:bg-sidebar-accent/50 has-[[aria-current=page]]:bg-sidebar-accent has-[[aria-haspopup=menu][aria-expanded=true]]:bg-sidebar-accent";

function SessionItem({ row, pinned, current, to, activity, tier, approval = false, showTier = false, checkout, projectId, pinDrag }: {
  row: SessionRow; pinned?: boolean; current: boolean; to: string; activity: SessionActivity | undefined; tier?: AttentionItem; approval?: boolean; showTier?: boolean; checkout?: Checkout; projectId: string | null; pinDrag?: PinDragRowProps;
}) {
  const drag = useRowDrag(row.id);
  const prefetch = usePrefetchTranscript();
  const warm = (): void => { if (!current) prefetch(row.id); };
  const press = useContext(PressRow);
  const indicator = rowIndicatorOf(activity, approval ? undefined : tier?.tier, current);
  return (
    <div className="group/session-row relative min-w-0 pb-1 text-muted-foreground">
      {pinDrag === undefined ? null : (
        <span data-slot="session-pin-handle" aria-hidden="true" title="Drag to reorder" {...pinDrag} className="absolute left-0 top-1 z-10 flex size-5 cursor-grab touch-none items-center justify-center rounded text-muted-foreground opacity-100 hover:text-foreground active:cursor-grabbing [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover/session-row:opacity-100 [@media(hover:hover)]:group-focus-within/session-row:opacity-100">
          <GripVerticalIcon className="size-3.5" aria-hidden="true" />
        </span>
      )}
      <Tip label={sessionTitle(row)} side="right">
        <Link to={to} {...drag} onPointerEnter={warm} onFocus={warm} onClick={press} aria-current={current ? "page" : undefined} className={cn(SESSION_LINK, pinDrag !== undefined && "pl-5", "aria-[current=page]:text-foreground")}>
          <SessionRowTitle row={row} pinned={pinned} approval={approval} indicator={indicator} />
        </Link>
      </Tip>
      <SessionRowDetails row={row} approval={approval} indicator={indicator} tier={showTier ? tier : undefined} checkout={checkout}
        onHistory={projectId === null ? undefined : () => showGitHistory({ projectId, sessionId: row.id, title: sessionTitle(row) })} />
    </div>
  );
}

function SessionSection({ row, label, actions, run, menu, currentId, focusedId, isRoot, checkoutOf, activity, children: item }: { activity: ActivityMap; row: SessionRow; label: string; actions: readonly RowAction[]; run: (action: RowAction) => void; menu: (onOpenChange: (open: boolean) => void) => ReactNode; currentId: string | null; focusedId: string | null; isRoot: boolean; checkoutOf: (id: string) => Checkout | undefined; children: ReactNode }) {
  const reveal = useRowReveal();
  const disclosure = useNestedDisclosure(row.id, isRoot, isRoot ? focusedId ?? undefined : null);
  const title = sessionTitle(row);
  const menuOpenChange = (open: boolean): void => {
    reveal.onMenuOpenChange(open);
  };
  return (
    <div data-slot="session-section" className={SESSION_ROW}>
      <RowContextMenu className={cn("relative", REVEAL_ROW)} rowProps={reveal.rowProps} label={label} actions={actions} run={run}>
        <PressRow.Provider value={disclosure.press}>
          {item}
        </PressRow.Provider>
        <div className={cn("relative z-10", REVEAL_CELL)} data-reveal={reveal.revealed}>
          {menu(menuOpenChange)}
        </div>
      </RowContextMenu>
      <NestedChildren rootId={row.id} currentId={currentId} title={title} disclosure={disclosure} showStatus={isRoot} checkoutOf={checkoutOf} activity={activity} />
    </div>
  );
}

export function SessionList({ query, currentId, projectId }: { query: string; currentId: string | null; projectId: string | null }) {
  const sessions = useScopedSessions(projectId);
  const checkoutOf = useSessionCheckouts(projectId);
  const dock = useFlag("dockEnabled");
  const waiting = useWaiting();
  const needsApproval = useMemo(() => new Set((waiting.data ?? []).map((item) => item.sessionId)), [waiting.data]);
  const showLabels = useStatusLabels();
  const tiers = useAttentionTiers(projectId).data;
  const activity = useSessionActivity();
  const { pinned, setPinned, movePin, isPinned } = useSessionPins(projectId);
  const groups = useMemo(() => groupSessions(sessions.data ?? [], needsApproval, query, { pinned }), [sessions.data, needsApproval, query, pinned]);
  const pinnedIds = useMemo(() => groups.pinned.map((row) => row.id), [groups.pinned]);
  const pinDrag = useSessionPinDrag({
    ids: pinnedIds,
    titleOf: (id) => { const row = (sessions.data ?? []).find((one) => one.id === id); return row === undefined ? "Untitled session" : sessionTitle(row); },
    onMove: movePin,
  });
  const tierOf = (id: string): AttentionItem | undefined => tiers?.get(id);
  const { menu, handlers, dialogs } = useSessionMenu({ onDeleted: (id) => (id === currentId ? navigate(SESSIONS_ROUTE) : undefined) });
  const { rootId } = useRootScope(currentId);
  const workspace = useResolvedWorkspace();
  const domain = workspace?.scope ?? GLOBAL_WORKSPACE;
  const inSession = workspace?.selection.kind === "session";
  const focusedChatId = useFocusedChatSession();
  const focusedId = inSession ? focusedChatId ?? null : currentId;
  const isCurrent = (id: string): boolean => id === focusedId;
  const targetOf = (id: string): string => id === currentId && focusedId !== id
    ? panePath({ ...domain, sessionId: id }, `chat:${id}`)
    : pathFor(SESSION_ROUTE, { id });
  const run = useRowActionRunner();
  const renderRow = (row: SessionRow & SessionMenuRow, canDragPin = false) => {
    const pin = isPinned(row.id);
    const dragPin = canDragPin && pin === true && pinnedIds.length > 1;
    const rowLabel = `Actions for ${sessionTitle(row)}`;
    const rowActionsList = rowActions(rowKind({ subAgent: false, inProject: projectId !== null }), { dock, running: false, unseen: false, pinned: pin });
    const rowRun = (action: RowAction): void => run(action, { id: row.id, setPinned, rootId: row.id === currentId ? row.id : null, dialogs: handlers(row) });
    const rowMenu = (onOpenChange: (open: boolean) => void): ReactNode => menu(row, { onOpenChange, pin: pin === undefined ? undefined : { pinned: pin, toggle: () => setPinned(row.id, !pin) } });
    return (
      <li key={row.id} data-session-pin-id={dragPin ? row.id : undefined} className={pinDrag.draggingId === row.id ? "opacity-50" : undefined}>
        <SessionSection row={row} label={rowLabel} actions={rowActionsList} run={rowRun} menu={rowMenu} currentId={currentId} focusedId={focusedId} isRoot={row.id === rootId} checkoutOf={checkoutOf} activity={activity}>
          <SessionItem pinned={pin} approval={needsApproval.has(row.id)} row={row} to={targetOf(row.id)} projectId={projectId} current={isCurrent(row.id)} activity={activity.get(row.id)} tier={tierOf(row.id)} showTier={showLabels} checkout={checkoutOf(row.id)} pinDrag={dragPin ? pinDrag.rowProps(row.id) : undefined} />
        </SessionSection>
      </li>
    );
  };

  const state = sessions.data === undefined ? loadState(sessions) : LoadState.Ready;
  switch (state) {
    case LoadState.Loading:
      return (
        <div className="flex flex-col gap-2 px-4 py-4" role="status" aria-label="Loading sessions">
          {[0, 1, 2, 3].map((index) => (
            <Skeleton key={index} className="h-10 w-full" />
          ))}
        </div>
      );
    case LoadState.Failed:
      return <p className="px-4 py-4 text-xs text-destructive">The sessions could not be loaded.</p>;
    case LoadState.Empty:
    case LoadState.Ready:
    case LoadState.Refreshing:
      break;
    default:
      return assertNever(state, "load state");
  }
  const empty = groups.attention.length === 0 && groups.pinned.length === 0 && groups.rest.length === 0;
  const none = query.trim() === "" ? "No sessions yet." : "No session matches.";
  return (
    <TooltipGroup>
    <div className="flex flex-col gap-2 px-1 pb-2">
      {dock ? <NeedsYou /> : null}
      {sessions.isError ? (
        <p role="alert" className="px-2 text-xs text-destructive">
          Not all sessions could be loaded.{" "}
          <button type="button" className="underline" disabled={sessions.isFetching} onClick={() => void sessions.refetch()}>Retry</button>
        </p>
      ) : null}
      {empty ? (
        <p className="px-2 py-2 text-xs text-muted-foreground">{none}</p>
      ) : (
        <ul aria-label="Sessions" data-session-pin-list="" className="flex flex-col gap-1">
          {groups.attention.map((row) => renderRow(row))}
          {groups.pinned.length > 0 && <li role="presentation" className="px-2 text-xs font-medium text-muted-foreground">Pinned</li>}
          {groups.pinned.map((row) => renderRow(row, true))}
          {groups.pinned.length > 0 && groups.rest.length > 0 && <li role="presentation" className="px-2 text-xs font-medium text-muted-foreground">Sessions</li>}
          {groups.rest.map((row) => renderRow(row))}
        </ul>
      )}
      {pinDrag.overlay}
      {dialogs}
    </div>
    </TooltipGroup>
  );
}
