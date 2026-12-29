import type { SessionActivity } from "@agent-harness/protocol";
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
import { byLastUserRequest, groupSessions, rowIndicatorOf, sessionTitle } from "./Grouping";
import { useAttentionTiers } from "./AttentionTiers";
import { useStatusLabels } from "./StatusLabels";
import { NestedChildren, useNestedDisclosure } from "./NestedChildren";
import { useRowActionRunner } from "./RowActions";
import { RowContextMenu } from "./RowContextMenu";
import { REVEAL_CELL, REVEAL_ROW, useRowReveal } from "./RowReveal";
import type { RowAction } from "./RowMenu";
import { rowActions, rowKind } from "./RowMenu";
import { useSessionPins } from "./SessionPins";
import { isCouncilConversation } from "../council/CouncilBindings";
import { FolderSection } from "./FolderSection";
import { FolderEventKind, folderOf, useSessionFolders } from "./SessionFolders";
import { NO_FILTERS, StatusFilter, activeFilterCount, matchesFilters } from "./SessionFilters";
import type { SessionFilters } from "./SessionFilters";
import { AttentionTier } from "@agent-harness/client-sdk";
import type { PinDragRowProps, PinDrop } from "./SessionPinDrag";
import { useSessionPinDrag } from "./SessionPinDrag";
import { useScopedSessions } from "./ScopedSessions";
import { Tip, TooltipGroup } from "./Tip";
import { useSessionCheckouts } from "../workspaces/ProjectCheckouts";
import type { Checkout } from "../workspaces/ProjectCheckouts";
import { SessionRowDetails, SessionRowTitle } from "./SessionRow";
import { usePrefetchTranscript } from "../chat/usePrefetchTranscript";
import { showGitHistory } from "../surfaces/RightSidebarState";


function useRowDrag(sessionId: string): { draggable?: true; onDragStart?: (event: DragEvent<HTMLElement>) => void } {
  const dock = useFlag("dockEnabled");
  return dock ? { draggable: true, onDragStart: (event) => { event.dataTransfer.setData(SESSION_DRAG_MIME, sessionId); event.dataTransfer.effectAllowed = "copyMove"; } } : {};
}

const PressRow = createContext<{ press: () => void; preferChat: boolean }>({ press: () => undefined, preferChat: false });

const SESSION_LINK = "block pt-1 outline-none after:absolute after:inset-y-0 after:-inset-x-1 after:z-[1] after:rounded-lg focus-visible:after:ring-3 focus-visible:after:ring-sidebar-ring/50";

const SESSION_ROW = "rounded-lg px-1 hover:bg-sidebar-accent/50 has-[[aria-current=page]]:bg-sidebar-accent has-[[aria-haspopup=menu][aria-expanded=true]]:bg-sidebar-accent";

function SessionItem({ row, pinDrag, pinned, current, to, activity, tier, approval = false, showTier = false, checkout, projectId }: {
  row: SessionRow; pinDrag?: PinDragRowProps; pinned?: boolean; current: boolean; to: (preferChat: boolean) => string; activity: SessionActivity | undefined; tier?: AttentionItem; approval?: boolean; showTier?: boolean; checkout?: Checkout; projectId: string | null;
}) {
  const drag = useRowDrag(row.id);
  const prefetch = usePrefetchTranscript();
  const warm = (): void => { if (!current) prefetch(row.id); };
  const { press, preferChat } = useContext(PressRow);
  const indicator = rowIndicatorOf(activity, approval ? undefined : tier?.tier, current);
  return (
    <div className="group/session-row relative min-w-0 pb-1 text-muted-foreground" onPointerDown={pinDrag?.onPointerDown}>
      <Tip label={sessionTitle(row)} side="right">
        <Link to={to(preferChat)} draggable={drag.draggable ?? pinDrag?.draggable} onDragStart={drag.onDragStart ?? pinDrag?.onDragStart} onPointerEnter={warm} onFocus={warm} onClick={press} aria-current={current ? "page" : undefined} className={cn(SESSION_LINK, pinDrag && "touch-none select-none active:cursor-grabbing", "aria-[current=page]:text-foreground")}>
          <SessionRowTitle row={row} pinned={pinned} approval={approval} indicator={indicator} />
        </Link>
      </Tip>
      <SessionRowDetails row={row} approval={approval} indicator={indicator} tier={showTier ? tier : undefined} checkout={checkout} branchLocked={!current}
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
        {/* Until the tree loads, avoid restoring a child tab on a parent press. */}
        <PressRow.Provider value={{ press: disclosure.press, preferChat: disclosure.hasChildren || disclosure.query.data === undefined }}>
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

export function SessionList({ query, filters = NO_FILTERS, currentId, projectId }: { query: string; filters?: SessionFilters; currentId: string | null; projectId: string | null }) {
  const sessions = useScopedSessions(projectId);
  const checkoutOf = useSessionCheckouts(projectId);
  const dock = useFlag("dockEnabled");
  const waiting = useWaiting();
  const needsApproval = useMemo(() => new Set((waiting.data ?? []).map((item) => item.sessionId)), [waiting.data]);
  const showLabels = useStatusLabels();
  const tiers = useAttentionTiers(projectId).data;
  const activity = useSessionActivity();
  const { pinned, setPinned, movePin, isPinned } = useSessionPins(projectId);
  const { folders, send } = useSessionFolders(projectId);
  const narrowing = activeFilterCount(filters) > 0;
  const keep = (row: SessionRow): boolean => {
    if (!narrowing) return true;
    const tier = tiers?.get(row.id)?.tier;
    const checkout = checkoutOf(row.id);
    const statuses: StatusFilter[] = [];
    if (needsApproval.has(row.id) || tier === AttentionTier.NeedsInput) statuses.push(StatusFilter.NeedsInput);
    if (activity.get(row.id) !== undefined || tier === AttentionTier.Working) statuses.push(StatusFilter.Working);
    if (tier === AttentionTier.RecentlyDone) statuses.push(StatusFilter.RecentlyDone);
    return matchesFilters(row, filters, {
      statuses, branches: checkout?.branches ?? [], inWorktree: (checkout?.worktrees.length ?? 0) > 0,
      council: isCouncilConversation({ sessionType: row.sessionType ?? "", labels: row.labels }), now: Date.now(),
    });
  };
  // Not memoized: the filters read live status and checkouts.
  const groups = groupSessions(sessions.data ?? [], needsApproval, query, { pinned, keep });
  const pinnedIds = useMemo(() => groups.pinned.map((row) => row.id), [groups.pinned.map((row) => row.id).join("\n")]);
  // A pinned session or one that needs approval shows in its own section, not in its folder.
  const loose = groups.rest.filter((row) => folderOf(folders, row.id) === undefined);
  const shownFolders = folders.flatMap((folder) => {
    const members = groups.rest.filter((row) => folder.sessionIds.includes(row.id)).sort(byLastUserRequest);
    return members.length === 0 ? [] : [{ folder, members }];
  });
  const canGroup = (id: string): boolean => groups.rest.some((row) => row.id === id) || groups.pinned.some((row) => row.id === id);
  const groupDrop = ({ sourceId, targetId, edge }: PinDrop): void => {
    if (!canGroup(sourceId)) return;
    if (edge === "out") {
      send({ kind: FolderEventKind.Removed, sessionId: sourceId });
      return;
    }
    const folder = folders.find((one) => `folder:${one.id}` === targetId);
    const session = loose.find((row) => `session:${row.id}` === targetId);
    if (folder === undefined && session === undefined) return;
    if (isPinned(sourceId) === true) setPinned(sourceId, false);
    if (folder !== undefined) send({ kind: FolderEventKind.Added, folderId: folder.id, sessionId: sourceId });
    else if (session !== undefined) send({ kind: FolderEventKind.Grouped, folderId: crypto.randomUUID(), targetId: session.id, sourceId });
  };
  const pinDrag = useSessionPinDrag({
    ids: pinnedIds,
    titleOf: (id) => { const row = (sessions.data ?? []).find((one) => one.id === id); return row === undefined ? "Untitled session" : sessionTitle(row); },
    onMove: movePin,
    grouping: {
      canDrag: canGroup,
      homeOf: (id) => { const folder = isPinned(id) === true ? undefined : folderOf(folders, id); return folder === undefined ? null : `folder:${folder.id}`; },
      onDrop: groupDrop,
    },
  });
  const tierOf = (id: string): AttentionItem | undefined => tiers?.get(id);
  const { menu, handlers, dialogs } = useSessionMenu({ onDeleted: (id) => {
    send({ kind: FolderEventKind.Removed, sessionId: id });
    if (id === currentId) navigate(SESSIONS_ROUTE);
  } });
  const { rootId } = useRootScope(currentId);
  const workspace = useResolvedWorkspace();
  const domain = workspace?.scope ?? GLOBAL_WORKSPACE;
  const inSession = workspace?.selection.kind === "session";
  const focusedChatId = useFocusedChatSession();
  const focusedId = inSession ? focusedChatId ?? null : currentId;
  const isCurrent = (id: string): boolean => id === focusedId;
  const targetOf = (id: string, preferChat: boolean): string => preferChat || (id === currentId && focusedId !== id)
    ? panePath({ ...domain, sessionId: id }, `chat:${id}`)
    : pathFor(SESSION_ROUTE, { id });
  const run = useRowActionRunner();
  const renderRow = (row: SessionRow & SessionMenuRow, canDragPin = false) => (
    <li key={row.id} data-session-pin-id={canDragPin && pinnedIds.length > 1 ? row.id : undefined}>{sessionNode(row)}</li>
  );
  const sessionNode = (row: SessionRow & SessionMenuRow) => {
    const pin = isPinned(row.id);
    const draggable = canGroup(row.id);
    const isTarget = loose.some((one) => one.id === row.id);
    const rowLabel = `Actions for ${sessionTitle(row)}`;
    const rowActionsList = rowActions(rowKind({ subAgent: false, inProject: projectId !== null }), { dock, running: false, unseen: false, pinned: pin, inFolder: folderOf(folders, row.id) !== undefined });
    const rowRun = (action: RowAction): void => run(action, { id: row.id, setPinned, removeFromFolder: (id) => send({ kind: FolderEventKind.Removed, sessionId: id }), rootId: row.id === currentId ? row.id : null, dialogs: handlers(row) });
    const rowMenu = (onOpenChange: (open: boolean) => void): ReactNode => menu(row, { onOpenChange, pin: pin === undefined ? undefined : { pinned: pin, toggle: () => setPinned(row.id, !pin) } });
    return (
      <div data-session-drop={isTarget ? `session:${row.id}` : undefined} className={cn("rounded-lg", pinDrag.draggingId === row.id && "opacity-50", pinDrag.overId === `session:${row.id}` && "ring-2 ring-primary ring-inset")}>
        <SessionSection row={row} label={rowLabel} actions={rowActionsList} run={rowRun} menu={rowMenu} currentId={currentId} focusedId={focusedId} isRoot={row.id === rootId} checkoutOf={checkoutOf} activity={activity}>
          <SessionItem pinDrag={draggable ? pinDrag.rowProps(row.id) : undefined} pinned={pin} approval={needsApproval.has(row.id)} row={row} to={(preferChat) => targetOf(row.id, preferChat)} projectId={projectId} current={isCurrent(row.id)} activity={activity.get(row.id)} tier={tierOf(row.id)} showTier={showLabels} checkout={checkoutOf(row.id)} />
        </SessionSection>
      </div>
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
  const none = query.trim() === "" && !narrowing ? "No sessions yet." : "No session matches.";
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
          {shownFolders.map(({ folder, members }) => (
            <li key={folder.id} data-session-drop={`folder:${folder.id}`} className={cn("rounded-lg px-1", pinDrag.overId === `folder:${folder.id}` && "ring-2 ring-primary ring-inset")}>
              <FolderSection folder={folder} expanded={!folder.collapsed || narrowing || query.trim() !== ""} holdsCurrent={members.some((row) => isCurrent(row.id))}
                onToggle={() => send({ kind: FolderEventKind.Toggled, folderId: folder.id })}
                onRename={(name) => send({ kind: FolderEventKind.Renamed, folderId: folder.id, name })}
                onDelete={() => send({ kind: FolderEventKind.Deleted, folderId: folder.id })}
                rows={members.map((row) => ({ id: row.id, node: sessionNode(row) }))} />
            </li>
          ))}
          {loose.map((row) => renderRow(row))}
        </ul>
      )}
      {pinDrag.overlay}
      {dialogs}
    </div>
    </TooltipGroup>
  );
}
