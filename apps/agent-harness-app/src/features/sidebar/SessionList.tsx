import { ArchiveIcon, ArrowLeftIcon, ShieldQuestionIcon } from "lucide-react";
import { useMemo, useState } from "react";
import type { DragEvent, ReactNode } from "react";

import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "cn";
import { formatShort } from "../../lib/Format";
import { Link, navigate, pathFor } from "../../router/Router";
import { SESSIONS_ROUTE, SESSION_ROUTE } from "../../screens/sessions/paths";
import { useWaiting } from "../approvals/Approvals";
import { AttentionState } from "../attention/Attention";
import { NeedsYou } from "../attention/NeedsYou";
import { StateDot } from "../attention/StateDot";
import { SESSION_DRAG_MIME } from "../layout/Constants";
import { openSessionOnDock } from "../layout/useDockKeys";
import { useFlag } from "../settings/Flags";
import { isArchived } from "../sessions/Edit";
import { useRootScope } from "../sessions/RootSession";
import { assertNever } from "@agent-harness/client-sdk";
import { LoadState, loadState } from "../../client/LoadState";
import { useSessionMenu } from "../sessions/SessionMenu";
import type { SessionMenuRow } from "../sessions/SessionMenu";
import { agentInitials, groupSessions, modelOf, sessionTitle } from "./Grouping";
import type { SessionRow } from "./Grouping";
import { CHAT_TAB_ID } from "../tabs/Tabs";
import { showChatTab, useChatTabs } from "../tabs/useChatTabs";
import { NestedChildren } from "./NestedChildren";
import { useScopedSessions } from "./ScopedSessions";
import { Tip } from "./Tip";

// The sidebar's middle: the sessions, most recent first, in one flat list. The ones that need a person (a pending approval) come first with their
// own marking and no header. Each row has a "More options" button (hover, focus, always on touch) with Rename, Settings and Archive. Archived
// sessions (the engine's `closed`) are not in the list: the "Archived" button under it switches to them (Restore, Delete). It shares the
// sessions list query, so what refreshes the chat refreshes it.

function AgentBadge({ agentRef, muted }: { agentRef: string; muted: boolean }) {
  return (
    <span aria-hidden="true" className={cn("inline-flex size-5 shrink-0 items-center justify-center rounded-md text-[0.625rem] font-semibold", muted ? "bg-muted text-muted-foreground" : "bg-primary/10 text-primary")}>
      {agentInitials(agentRef)}
    </span>
  );
}

function Time({ iso }: { iso: string }) {
  return (
    <time dateTime={iso} title={new Date(iso).toLocaleString()} className="shrink-0 text-xs text-muted-foreground tabular-nums [@media(hover:hover)]:group-focus-within/row:opacity-0 [@media(hover:hover)]:group-hover/row:opacity-0">
      {formatShort(iso)}
    </time>
  );
}

/** A click on a row: its chat tab shows, and with the dock on screen the session opens in the focused pane right away (the address follows the pane). */
function openFromRow(sessionId: string): void {
  showChatTab(sessionId);
  openSessionOnDock(sessionId);
}

/** With the dock on a row can be dragged onto it (the drop opens the session in a pane there). */
function useRowDrag(sessionId: string): { draggable?: true; onDragStart?: (event: DragEvent<HTMLElement>) => void } {
  const dock = useFlag("dockEnabled");
  return dock ? { draggable: true, onDragStart: (event) => { event.dataTransfer.setData(SESSION_DRAG_MIME, sessionId); event.dataTransfer.effectAllowed = "copyMove"; } } : {};
}

/** The dot of a row, with the dock on: needs you (the working and done states show only where the list already knows them, which it does not). */
function RowDot({ blocked }: { blocked: boolean }) {
  const dock = useFlag("dockEnabled");
  return dock && blocked ? <StateDot state={AttentionState.NeedsYou} /> : null;
}

const ROW = "block rounded-lg px-2 py-1.5 [@media(hover:none)]:pr-9 outline-none hover:bg-sidebar-accent focus-visible:ring-3 focus-visible:ring-sidebar-ring/50 aria-[current=page]:bg-sidebar-accent";

/** A session that needs attention: agent, the approval marking, the title in bold, the model, the time. */
function AttentionItem({ row, current }: { row: SessionRow; current: boolean }) {
  const drag = useRowDrag(row.id);
  const model = modelOf(row);
  return (
    <Tip label={sessionTitle(row)} side="right">
      <Link to={pathFor(SESSION_ROUTE, { id: row.id })} {...drag} aria-current={current ? "page" : undefined} onClick={() => openFromRow(row.id)} className={cn(ROW, "flex flex-col gap-0.5")}>
        <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <AgentBadge agentRef={row.agentRef} muted={false} />
          <span className="min-w-0 flex-1 truncate">{row.agentRef}</span>
          <RowDot blocked />
          <span className="flex shrink-0 items-center gap-1 font-medium text-amber-700 dark:text-amber-400">
            <ShieldQuestionIcon className="size-3.5" aria-hidden="true" />
            Needs approval
          </span>
        </span>
        <span className="flex items-baseline gap-2">
          <span className="min-w-0 flex-1 truncate text-sm font-semibold">{sessionTitle(row)}</span>
          <Time iso={row.updatedAt} />
        </span>
        {model === null ? null : <span className="truncate text-xs text-muted-foreground">{model}</span>}
      </Link>
    </Tip>
  );
}

/** A session with nothing waiting: one muted line, the badge, the title, the model, the time. */
export function PlainItem({ row, current, note = null }: { row: SessionRow; current: boolean; /** A short line under the title, such as the task folder a project session works in. */ note?: string | null }) {
  const drag = useRowDrag(row.id);
  const model = modelOf(row);
  return (
    <Tip label={sessionTitle(row)} side="right">
      <Link to={pathFor(SESSION_ROUTE, { id: row.id })} {...drag} aria-current={current ? "page" : undefined} onClick={() => openFromRow(row.id)} className={cn(ROW, "flex items-center gap-2 text-muted-foreground aria-[current=page]:text-foreground")}>
        <AgentBadge agentRef={row.agentRef} muted />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-sm">{sessionTitle(row)}</span>
          {note === null ? null : <span className="truncate text-xs opacity-70">{note}</span>}
          {model === null ? null : <span className="truncate text-xs opacity-70">{model}</span>}
        </span>
        <Time iso={row.updatedAt} />
      </Link>
    </Tip>
  );
}

export function SessionList({ query, currentId, projectId }: { query: string; currentId: string | null; projectId: string | null }) {
  const [view, setView] = useState<"live" | "archived">("live");
  const sessions = useScopedSessions(projectId);
  const dock = useFlag("dockEnabled");
  const waiting = useWaiting();
  const needsApproval = useMemo(() => new Set((waiting.data ?? []).map((item) => item.sessionId)), [waiting.data]);
  const groups = useMemo(() => groupSessions(sessions.data ?? [], needsApproval, query, view), [sessions.data, needsApproval, query, view]);
  const archivedCount = (sessions.data ?? []).filter(isArchived).length;
  // Deleting the open session leaves its chat: it is gone.
  const { menu, dialogs } = useSessionMenu({ onDeleted: (id) => (id === currentId ? navigate(SESSIONS_ROUTE) : undefined) });
  // The sub-agents nest under the row of the open chat's root (the chat itself, or the parent of the open sub-agent): one read, for that row only.
  const { rootId } = useRootScope(view === "live" ? currentId : null);
  // The root row is the open one only while its own Chat tab is shown (with a sub-agent's tab shown, that nested row is); a click on it shows the Chat tab.
  const rootTab = useChatTabs(rootId ?? "", "").active;
  const isCurrent = (id: string): boolean => id === currentId && (id !== rootId || rootTab === CHAT_TAB_ID);
  const withMenu = (row: SessionRow & SessionMenuRow, item: ReactNode) => (
    <li key={row.id}>
      <div className="group/row relative">
        {item}
        {menu(row)}
      </div>
      {row.id === rootId ? <NestedChildren rootId={row.id} currentId={currentId} title={sessionTitle(row)} /> : null}
    </li>
  );

  const state = loadState(sessions);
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
  const empty = groups.attention.length === 0 && groups.rest.length === 0;
  const none = view === "archived" ? "No archived sessions." : query.trim() === "" ? "No sessions yet." : "No session matches.";
  return (
    <div className="flex flex-col gap-2 px-2 pb-2">
      {view === "live" && dock ? <NeedsYou /> : null}
      {view === "archived" ? (
        <button type="button" onClick={() => setView("live")} className="flex w-full items-center gap-2 rounded-md px-2 py-1 text-xs font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-sidebar-ring/50">
          <ArrowLeftIcon className="size-4" aria-hidden="true" />
          <span>Back to sessions</span>
        </button>
      ) : null}
      {empty ? (
        <p className="px-2 py-2 text-xs text-muted-foreground">{none}</p>
      ) : (
        <ul aria-label={view === "archived" ? "Archived sessions" : "Sessions"} className="flex flex-col gap-0.5">
          {groups.attention.map((row) => withMenu(row, <AttentionItem row={row} current={isCurrent(row.id)} />))}
          {groups.rest.map((row) => withMenu(row, <PlainItem row={row} current={isCurrent(row.id)} />))}
        </ul>
      )}
      {view === "live" && archivedCount > 0 ? (
        <button type="button" onClick={() => setView("archived")} className="flex w-full items-center gap-2 rounded-md px-2 py-1 text-xs font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-sidebar-ring/50">
          <ArchiveIcon className="size-4" aria-hidden="true" />
          <span>Archived</span>
          <span className="ml-auto tabular-nums">{archivedCount}</span>
        </button>
      ) : null}
      {dialogs}
    </div>
  );
}
