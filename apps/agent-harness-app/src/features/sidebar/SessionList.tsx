import { FadeText } from "@/components/ui/fade-text";
import { ArrowDownWideNarrowIcon, ShieldQuestionIcon } from "lucide-react";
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
import { useRootScope } from "../sessions/RootSession";
import type { SessionMenuRow } from "../sessions/SessionMenu";
import { useSessionMenu } from "../sessions/SessionMenu";
import { useFlag } from "../settings/Flags";
import type { SessionRow } from "./Grouping";
import type { AttentionItem } from "./Grouping";
import { SortMode, groupSessions, ownerLabel, rowTierLabel, sessionTitle } from "./Grouping";
import { useWhoami } from "./Whoami";
import { useRowModel } from "../chat/SessionModel";
import { useAttentionTiers } from "./AttentionTiers";
import { setSortMode, toggleSort, useSortMode } from "./SortPref";
import { NestedChildren, SubAgentToggle, useNestedDisclosure } from "./NestedChildren";
import { useRowActionRunner } from "./RowActions";
import { RowContextMenu } from "./RowContextMenu";
import { REVEAL_CELL, REVEAL_ROW, REVEAL_ROW_WIDE, useRowReveal } from "./RowReveal";
import type { RowAction } from "./RowMenu";
import { rowActions, rowKind } from "./RowMenu";
import { useScopedSessions } from "./ScopedSessions";
import { Tip } from "./Tip";
import { ModelText } from "../models/AiIcon";

// The sidebar's middle: the sessions, most recent first, in one flat list. The ones that need a person (a pending approval) come first with their
// own marking and no header. A row is the title, then the model and the time (no avatar). Each row has a "More options" button (it slides in and pushes the row's content aside on hover and keyboard focus, always there on touch; `RowReveal.ts`), preceded in the open chat's root row, when it has sub-agents, by the sub-agent disclosure toggle (`SubAgentToggle`, whose column then opens to two control widths) with Rename, Settings and Archive, and the right mouse button (or the ContextMenu key) opens the row's context menu (`RowMenu.ts`). Archived
// sessions (the engine's `closed`) are not in the list and have no row here: Settings > Sessions > Archived has them, where they are restored or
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

/**
 * The container of a row and its buttons: one hover surface, one current surface, one open-menu surface. Only the More options menu trigger
 * (`aria-haspopup=menu`) opens the surface by its `aria-expanded`: the sub-agent toggle in the same cell has `aria-expanded` too and must not
 * light the row up while the sub-agents are shown (the current page still does, via its link). The reveal grid class is added by `MenuRow`
 * (`REVEAL_ROW`, or `REVEAL_ROW_WIDE` beside a toggle).
 */
const SESSION_ROW = "rounded-lg px-1 hover:bg-sidebar-accent/50 has-[[aria-current=page]]:bg-sidebar-accent has-[[aria-haspopup=menu][aria-expanded=true]]:bg-sidebar-accent";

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
          <FadeText className="min-w-0 flex-1 text-sm font-semibold text-foreground">{sessionTitle(row)}</FadeText>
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
        <FadeText className="text-sm">{sessionTitle(row)}</FadeText>
        <Secondary row={row} tier={tier} />
      </Link>
    </Tip>
  );
}

/**
 * A row and its trailing buttons: the button column opens on hover or keyboard focus and pushes the row's content aside (`RowReveal.ts`); the
 * right mouse button opens the context menu. `toggle` (the root row's sub-agent disclosure, when it has sub-agents) sits before More options in
 * the same column, which is then two control widths wide (`REVEAL_ROW_WIDE`); a row without one keeps `REVEAL_ROW`.
 */
function MenuRow({ label, actions, run, menu, toggle, children }: { label: string; actions: readonly RowAction[]; run: (action: RowAction) => void; menu: (onOpenChange: (open: boolean) => void) => ReactNode; toggle?: ReactNode; children: ReactNode }) {
  const reveal = useRowReveal();
  const wide = toggle !== undefined && toggle !== null;
  // The row keeps the layout it opened the menu with (row hover and pointer focus count while the menu is open, `ProjectRowState.ts`).
  const menuOpenChange = (open: boolean): void => {
    reveal.onMenuOpenChange(open);
  };
  return (
    <RowContextMenu className={wide ? `${SESSION_ROW} ${REVEAL_ROW_WIDE}` : `${SESSION_ROW} ${REVEAL_ROW}`} rowProps={reveal.rowProps} label={label} actions={actions} run={run}>
      {children}
      <div className={REVEAL_CELL} data-reveal={reveal.revealed}>
        {toggle}
        {menu(menuOpenChange)}
      </div>
    </RowContextMenu>
  );
}

/** The open chat's root row: the session row and, under it, its sub-agents. Owns the one delegate read and the disclosure state, so the row's toggle and the strip/list share it. */
function RootRow({ row, label, actions, run, menu, currentId, children: item }: { row: SessionRow; label: string; actions: readonly RowAction[]; run: (action: RowAction) => void; menu: (onOpenChange: (open: boolean) => void) => ReactNode; currentId: string | null; children: ReactNode }) {
  const disclosure = useNestedDisclosure(row.id);
  const title = sessionTitle(row);
  return (
    <>
      <MenuRow label={label} actions={actions} run={run} menu={menu} toggle={<SubAgentToggle disclosure={disclosure} title={title} />}>
        {item}
      </MenuRow>
      <NestedChildren rootId={row.id} currentId={currentId} disclosure={disclosure} />
    </>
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
  // Deleting the open session leaves its chat: it is gone.
  const { menu, handlers, dialogs } = useSessionMenu({ onDeleted: (id) => (id === currentId ? navigate(SESSIONS_ROUTE) : undefined) });
  // The sub-agents nest under the row of the open chat's root (the chat itself, or the parent of the open sub-agent): one read, for that row only.
  const { rootId } = useRootScope(currentId);
  const isCurrent = (id: string): boolean => id === currentId;
  const run = useRowActionRunner();
  const withMenu = (row: SessionRow & SessionMenuRow, item: ReactNode) => {
    const rowLabel = `Actions for ${sessionTitle(row)}`;
    const rowActionsList = rowActions(rowKind({ subAgent: false, inProject: projectId !== null }), { dock, running: false, unseen: false });
    const rowRun = (action: RowAction): void => run(action, { id: row.id, rootId: null, dialogs: handlers(row) });
    const rowMenu = (onOpenChange: (open: boolean) => void): ReactNode => menu(row, { onOpenChange });
    return (
      <li key={row.id}>
        {row.id === rootId ? (
          <RootRow row={row} label={rowLabel} actions={rowActionsList} run={rowRun} menu={rowMenu} currentId={currentId}>
            {item}
          </RootRow>
        ) : (
          <MenuRow label={rowLabel} actions={rowActionsList} run={rowRun} menu={rowMenu}>
            {item}
          </MenuRow>
        )}
      </li>
    );
  };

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
      {dialogs}
    </div>
  );
}
