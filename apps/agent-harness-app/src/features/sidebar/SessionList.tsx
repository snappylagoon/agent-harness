import { ArchiveIcon, ArrowDownWideNarrowIcon, ShieldQuestionIcon } from "lucide-react";
import type { DragEvent, ReactNode } from "react";
import { useMemo } from "react";

import { Skeleton } from "@/components/ui/skeleton";
import { assertNever } from "@agent-harness/client-sdk";
import { cn } from "cn";
import { LoadState, loadState } from "../../client/LoadState";
import { useDisplayFormat } from "../localization/DisplayFormat";
import { Link, navigate, pathFor } from "../../router/Router";
import { SESSIONS_ROUTE, SESSION_ROUTE } from "../../screens/sessions/paths";
import { useWaiting } from "../approvals/Approvals";
import { AttentionState } from "../attention/Attention";
import { NeedsYou } from "../attention/NeedsYou";
import { StateDot } from "../attention/StateDot";
import { SESSION_DRAG_MIME } from "../layout/Constants";
import { isArchived } from "../sessions/Edit";
import { useRootScope } from "../sessions/RootSession";
import type { SessionMenuRow } from "../sessions/SessionMenu";
import { useSessionMenu } from "../sessions/SessionMenu";
import { useFlag } from "../settings/Flags";
import { ARCHIVED_SESSIONS_ADDRESS } from "../settings/SessionsView";
import type { SessionRow } from "./Grouping";
import type { AttentionItem } from "./Grouping";
import { SortMode, groupSessions, ownerLabel, rowTierLabel, sessionTitle } from "./Grouping";
import { useWhoami } from "./Whoami";
import { useRowModel } from "../chat/SessionModel";
import { useAttentionTiers } from "./AttentionTiers";
import { setSortMode, toggleSort, useSortMode } from "./SortPref";
import { NestedChildren } from "./NestedChildren";
import { useRowActionRunner } from "./RowActions";
import { RowContextMenu } from "./RowContextMenu";
import { REVEAL_CELL, REVEAL_ROW, useRowReveal } from "./RowReveal";
import type { RowAction } from "./RowMenu";
import { rowActions, rowKind } from "./RowMenu";
import { useScopedSessions } from "./ScopedSessions";
import { Tip } from "./Tip";
import { ModelText } from "../models/AiIcon";

// The sidebar's middle: the sessions, most recent first, in one flat list. The ones that need a person (a pending approval) come first with their
// own marking and no header. A row is the title, then the model and the time (no avatar). Each row has a "More options" button (it slides in and pushes the row's content aside on hover and keyboard focus, always there on touch; `RowReveal.ts`) with Rename, Settings and Archive, and the right mouse button (or the ContextMenu key) opens the row's context menu (`RowMenu.ts`). Archived
// sessions (the engine's `closed`) are not in the list: the "Archived" button under it opens Settings > Sessions > Archived, where they are restored or
// deleted. It shares the sessions list query, so what refreshes the chat refreshes it.

/** The sort toggle (by attention or by time). It sits in the search row of the sidebar header (`SidebarFrame.tsx`), on the same row as the search input, in Chats and in Projects. */
export function SortButton() {
  const sort = useSortMode();
  const smart = sort === SortMode.Smart;
  return (
    <Tip label="Sort by attention" side="right">
      <button type="button" aria-label="Sort by attention" aria-pressed={smart} onClick={() => setSortMode(toggleSort(sort))} className="inline-flex size-(--chrome-control-height) shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-sidebar-ring/50 aria-pressed:bg-sidebar-accent aria-pressed:text-foreground">
        <ArrowDownWideNarrowIcon className="size-4" aria-hidden="true" />
      </button>
    </Tip>
  );
}

function Time({ iso }: { iso: string }) {
  const display = useDisplayFormat();
  return (
    <time dateTime={iso} title={display.formatTime(iso)} className="shrink-0 text-xs text-muted-foreground tabular-nums">
      {display.formatShort(iso)}
    </time>
  );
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

// The row is the link only: the hover and current background belong to the container (`SESSION_ROW`), which also holds the More options button, so one surface lights up.
const ROW = "block rounded-lg py-1 outline-none focus-visible:ring-3 focus-visible:ring-sidebar-ring/50";

/** The container of a row and its button: one hover surface, one current surface, one open-menu surface. */
const SESSION_ROW = `${REVEAL_ROW} rounded-lg px-1 hover:bg-sidebar-accent has-[[aria-current=page]]:bg-sidebar-accent has-[[aria-expanded=true]]:bg-sidebar-accent`;

/** The second line of every row: the model (truncating) and the time. */
function Secondary({ row, tier }: { row: SessionRow; tier?: AttentionItem }) {
  const model = useRowModel(row);
  const owner = ownerLabel(row, useWhoami());
  return (
    <span className="flex items-baseline gap-2">
      {owner === null ? null : <span data-owner-label className="shrink-0 text-xs opacity-70">{owner}</span>}
      <span className="min-w-0 flex-1 text-xs opacity-70"><ModelText address={model} /></span>
      {tier === undefined ? null : (
        <span data-attention-tier={tier.tier} data-restored={tier.restored ? "true" : undefined} className="max-w-[50%] shrink-0 truncate text-xs">
          {rowTierLabel(tier)}
        </span>
      )}
      <Time iso={row.updatedAt} />
    </span>
  );
}

/** A session that needs attention: the title in bold with the approval marking (its text is for a screen reader), then the model and the time. */
function AttentionItem({ row, current, tier }: { row: SessionRow; current: boolean; tier?: AttentionItem }) {
  const drag = useRowDrag(row.id);
  return (
    <Tip label={sessionTitle(row)} side="right">
      <Link to={pathFor(SESSION_ROUTE, { id: row.id })} {...drag} aria-current={current ? "page" : undefined} className={cn(ROW, "flex flex-col text-muted-foreground")}>
        <span className="flex items-center gap-1.5">
          <RowDot blocked />
          <span className="min-w-0 flex-1 truncate text-sm font-semibold text-foreground">{sessionTitle(row)}</span>
          <ShieldQuestionIcon className="size-3.5 shrink-0 text-amber-700 dark:text-amber-400" aria-hidden="true" />
          <span className="sr-only">Needs approval</span>
        </span>
        <Secondary row={row} tier={tier} />
      </Link>
    </Tip>
  );
}

/** A session with nothing waiting: the title, then the model and the time. */
export function PlainItem({ row, current, tier }: { row: SessionRow; current: boolean; tier?: AttentionItem }) {
  const drag = useRowDrag(row.id);
  return (
    <Tip label={sessionTitle(row)} side="right">
      <Link to={pathFor(SESSION_ROUTE, { id: row.id })} {...drag} aria-current={current ? "page" : undefined} className={cn(ROW, "flex flex-col text-muted-foreground aria-[current=page]:text-foreground")}>
        <span className="truncate text-sm">{sessionTitle(row)}</span>
        <Secondary row={row} tier={tier} />
      </Link>
    </Tip>
  );
}

/** A row and its More options button: the button's column opens on hover or keyboard focus and pushes the row's content aside (`RowReveal.ts`); the right mouse button opens the context menu. */
function MenuRow({ label, actions, run, menu, children }: { label: string; actions: readonly RowAction[]; run: (action: RowAction) => void; menu: (onOpenChange: (open: boolean) => void) => ReactNode; children: ReactNode }) {
  const reveal = useRowReveal();
  return (
    <RowContextMenu className={SESSION_ROW} rowProps={reveal.rowProps} label={label} actions={actions} run={run}>
      {children}
      <div className={REVEAL_CELL} data-reveal={reveal.revealed}>
        {menu(reveal.onMenuOpenChange)}
      </div>
    </RowContextMenu>
  );
}

export function SessionList({ query, currentId, projectId }: { query: string; currentId: string | null; projectId: string | null }) {
  const sessions = useScopedSessions(projectId);
  const dock = useFlag("dockEnabled");
  const waiting = useWaiting();
  const needsApproval = useMemo(() => new Set((waiting.data ?? []).map((item) => item.sessionId)), [waiting.data]);
  const sort = useSortMode();
  const smart = sort === SortMode.Smart;
  const tiers = useAttentionTiers(projectId, smart).data;
  const groups = useMemo(() => groupSessions(sessions.data ?? [], needsApproval, query, { sort, tiers }), [sessions.data, needsApproval, query, sort, tiers]);
  const tierOf = (id: string): AttentionItem | undefined => (smart ? tiers?.get(id) : undefined);
  const archivedCount = (sessions.data ?? []).filter(isArchived).length;
  // Deleting the open session leaves its chat: it is gone.
  const { menu, handlers, dialogs } = useSessionMenu({ onDeleted: (id) => (id === currentId ? navigate(SESSIONS_ROUTE) : undefined) });
  // The sub-agents nest under the row of the open chat's root (the chat itself, or the parent of the open sub-agent): one read, for that row only.
  const { rootId } = useRootScope(currentId);
  const isCurrent = (id: string): boolean => id === currentId;
  const run = useRowActionRunner();
  const withMenu = (row: SessionRow & SessionMenuRow, item: ReactNode) => (
    <li key={row.id}>
      <MenuRow
        label={`Actions for ${sessionTitle(row)}`}
        actions={rowActions(rowKind({ subAgent: false, inProject: projectId !== null }), { dock, running: false, unseen: false })}
        run={(action) => run(action, { id: row.id, rootId: null, dialogs: handlers(row) })}
        menu={(onOpenChange) => menu(row, { onOpenChange })}
      >
        {item}
      </MenuRow>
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
  const none = query.trim() === "" ? "No sessions yet." : "No session matches.";
  return (
    <div className="flex flex-col gap-2 px-1 pb-2">
      {dock ? <NeedsYou /> : null}
      {empty ? (
        <p className="px-2 py-2 text-xs text-muted-foreground">{none}</p>
      ) : (
        <ul aria-label="Sessions" className="flex flex-col gap-0.5">
          {groups.attention.map((row) => withMenu(row, <AttentionItem row={row} current={isCurrent(row.id)} tier={tierOf(row.id)} />))}
          {groups.rest.map((row) => withMenu(row, <PlainItem row={row} current={isCurrent(row.id)} tier={tierOf(row.id)} />))}
        </ul>
      )}
      {archivedCount > 0 ? (
        <button type="button" aria-label={`Archived sessions (${archivedCount}), open in Settings`} onClick={() => navigate(ARCHIVED_SESSIONS_ADDRESS)} className="flex w-full items-center gap-2 rounded-md px-2 py-1 text-xs font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-sidebar-ring/50">
          <ArchiveIcon className="size-4" aria-hidden="true" />
          <span>Archived</span>
          <span className="ml-auto tabular-nums">{archivedCount}</span>
        </button>
      ) : null}
      {dialogs}
    </div>
  );
}
