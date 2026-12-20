import { FadeText } from "@/components/ui/fade-text";
import { ArrowDownWideNarrowIcon, Loader2Icon, ShieldQuestionIcon } from "lucide-react";
import type { DragEvent, ReactNode } from "react";
import { createContext, useContext, useMemo } from "react";

import { Skeleton } from "@/components/ui/skeleton";
import { AttentionTier, assertNever } from "@agent-harness/client-sdk";
import { cn } from "cn";
import { LoadState, loadState } from "../../client/LoadState";
import { useDisplayFormat } from "../localization/DisplayFormat";
import { Link, navigate, pathFor } from "../../router/Router";
import { SESSIONS_ROUTE, SESSION_ROUTE } from "../../screens/sessions/paths";
import { useWaiting } from "../approvals/Approvals";
import { ATTENTION_TEXT, AttentionState } from "../attention/Attention";
import { NeedsYou } from "../attention/NeedsYou";
import { StateDot } from "../attention/StateDot";
import { SESSION_DRAG_MIME } from "../layout/Constants";
import { useRootScope } from "../sessions/RootSession";
import type { SessionMenuRow } from "../sessions/SessionMenu";
import { useSessionMenu } from "../sessions/SessionMenu";
import { useFlag } from "../settings/Flags";
import type { SessionRow } from "./Grouping";
import type { AttentionItem } from "./Grouping";
import { RowIndicator, SortMode, groupSessions, ownerLabel, rowIndicatorOf, rowTierLabel, sessionTitle } from "./Grouping";
import { useWhoami } from "./Whoami";
import { useRowModel } from "../chat/SessionModel";
import { useAttentionTiers } from "./AttentionTiers";
import { setSortMode, toggleSort, useSortMode } from "./SortPref";
import { workingSessionsOf } from "./Agents";
import { NestedChildren, SubAgentToggle, useNestedDisclosure } from "./NestedChildren";
import { useRowActionRunner } from "./RowActions";
import { RowContextMenu } from "./RowContextMenu";
import { REVEAL_CELL, REVEAL_ROW, REVEAL_ROW_WIDE, useRowReveal } from "./RowReveal";
import type { RowAction } from "./RowMenu";
import { rowActions, rowKind } from "./RowMenu";
import { useScopedSessions } from "./ScopedSessions";
import { Tip } from "./Tip";
import { ModelText } from "../models/AiIcon";
import { CheckoutSummary, projectRootCheckout, useProjectBranchList, useProjectWorkspaceList, workspaceCheckout, workspacesBySession } from "../workspaces/ProjectCheckouts";
import type { Checkout } from "../workspaces/ProjectCheckouts";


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

function useRowDrag(sessionId: string): { draggable?: true; onDragStart?: (event: DragEvent<HTMLElement>) => void } {
  const dock = useFlag("dockEnabled");
  return dock ? { draggable: true, onDragStart: (event) => { event.dataTransfer.setData(SESSION_DRAG_MIME, sessionId); event.dataTransfer.effectAllowed = "copyMove"; } } : {};
}

function RowDot({ blocked }: { blocked: boolean }) {
  const dock = useFlag("dockEnabled");
  return dock && blocked ? <StateDot state={AttentionState.NeedsYou} /> : null;
}

const WorkingChildren = createContext<ReadonlySet<string>>(new Set());

const ROW = "block rounded-lg py-1 outline-none focus-visible:ring-3 focus-visible:ring-sidebar-ring/50";

const SESSION_ROW = "rounded-lg px-1 hover:bg-sidebar-accent/50 has-[[aria-current=page]]:bg-sidebar-accent has-[[aria-haspopup=menu][aria-expanded=true]]:bg-sidebar-accent";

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

function AttentionItem({ row, current, tier, checkout }: { row: SessionRow; current: boolean; tier?: AttentionItem; checkout?: Checkout }) {
  const drag = useRowDrag(row.id);
  const subAgentWorking = useContext(WorkingChildren).has(row.id);
  return (
    <div className="min-w-0">
      <Tip label={sessionTitle(row)} side="right">
        <Link to={pathFor(SESSION_ROUTE, { id: row.id })} {...drag} aria-current={current ? "page" : undefined} className={cn(ROW, "flex flex-col text-muted-foreground", checkout !== undefined && "pb-0")}>
          <span className="flex items-center gap-1.5">
            <RowDot blocked />
            <FadeText className="min-w-0 flex-1 text-sm font-semibold text-foreground">{sessionTitle(row)}</FadeText>
            {subAgentWorking ? <RowStatus indicator={RowIndicator.Working} /> : null}
            <ShieldQuestionIcon className="size-3.5 shrink-0 text-amber-700 dark:text-amber-400" aria-hidden="true" />
            <span className="sr-only">Needs approval</span>
          </span>
          <Secondary row={row} tier={tier} />
        </Link>
      </Tip>
      {checkout === undefined ? null : <CheckoutSummary checkout={checkout} session={{ id: row.id, running: true }} />}
    </div>
  );
}

function RowStatus({ indicator }: { indicator: RowIndicator }) {
  if (indicator === RowIndicator.None) return null;
  const label = indicator === RowIndicator.Working ? ATTENTION_TEXT.working : ATTENTION_TEXT.doneUnseen;
  return (
    <span data-slot="session-status" data-status={indicator} role="img" aria-label={label} title={label} className="inline-flex size-4 shrink-0 items-center justify-center">
      {indicator === RowIndicator.Working ? (
        <Loader2Icon data-slot="session-working" aria-hidden="true" className="size-3.5 text-muted-foreground motion-safe:animate-spin" />
      ) : (
        <StateDot state={AttentionState.DoneUnseen} />
      )}
    </span>
  );
}

export function PlainItem({ row, current, tier, showTier = false, checkout }: { row: SessionRow; current: boolean; tier?: AttentionItem; showTier?: boolean; checkout?: Checkout }) {
  const drag = useRowDrag(row.id);
  const subAgentWorking = useContext(WorkingChildren).has(row.id);
  const indicator = rowIndicatorOf(tier?.tier, current, subAgentWorking);
  return (
    <div className="min-w-0">
      <Tip label={sessionTitle(row)} side="right">
        <Link to={pathFor(SESSION_ROUTE, { id: row.id })} {...drag} aria-current={current ? "page" : undefined} className={cn(ROW, "flex flex-col text-muted-foreground aria-[current=page]:text-foreground", checkout !== undefined && "pb-0")}>
          <span className="flex items-center gap-1.5">
            <FadeText className={cn("min-w-0 flex-1 text-sm", indicator === RowIndicator.DoneUnseen && "font-medium text-foreground")}>{sessionTitle(row)}</FadeText>
            <RowStatus indicator={indicator} />
          </span>
          <Secondary row={row} tier={showTier ? tier : undefined} />
        </Link>
      </Tip>
      {checkout === undefined ? null : <CheckoutSummary checkout={checkout} session={{ id: row.id, running: tier?.tier === AttentionTier.Working || tier?.tier === AttentionTier.NeedsInput }} />}
    </div>
  );
}

function SessionSection({ row, label, actions, run, menu, currentId, isRoot, children: item }: { row: SessionRow; label: string; actions: readonly RowAction[]; run: (action: RowAction) => void; menu: (onOpenChange: (open: boolean) => void) => ReactNode; currentId: string | null;  isRoot: boolean; children: ReactNode }) {
  const reveal = useRowReveal();
  const disclosure = useNestedDisclosure(row.id, isRoot);
  const title = sessionTitle(row);
  const working = workingSessionsOf(disclosure.query.data ?? []);
  const menuOpenChange = (open: boolean): void => {
    reveal.onMenuOpenChange(open);
  };
  return (
    <div data-slot="session-section" className={SESSION_ROW}>
      <RowContextMenu className={disclosure.hasChildren ? REVEAL_ROW_WIDE : REVEAL_ROW} rowProps={reveal.rowProps} label={label} actions={actions} run={run}>
        <WorkingChildren.Provider value={working}>{item}</WorkingChildren.Provider>
        {disclosure.hasChildren ? <SubAgentToggle disclosure={disclosure} title={title} /> : null}
        <div className={REVEAL_CELL} data-reveal={reveal.revealed}>
          {menu(menuOpenChange)}
        </div>
      </RowContextMenu>
      <NestedChildren rootId={row.id} currentId={currentId} disclosure={disclosure} showStatus={isRoot} />
    </div>
  );
}

export function SessionList({ query, currentId, projectId }: { query: string; currentId: string | null; projectId: string | null }) {
  const sessions = useScopedSessions(projectId);
  const workspaces = useProjectWorkspaceList(projectId).data;
  const rootBranches = useProjectBranchList(projectId).data;
  const boundWorkspaces = useMemo(() => workspacesBySession(workspaces?.items ?? []), [workspaces]);
  const rootCheckout = useMemo(() => projectRootCheckout(rootBranches, workspaces?.external ?? []), [rootBranches, workspaces]);
  const checkoutOf = (id: string): Checkout | undefined => {
    if (workspaces === undefined) return undefined;
    const workspace = boundWorkspaces.get(id);
    if (workspace !== undefined) return workspaceCheckout(workspace.name, workspace);
    return rootCheckout.branches.length === 0 && rootCheckout.worktrees.length === 0 ? undefined : rootCheckout;
  };
  const dock = useFlag("dockEnabled");
  const waiting = useWaiting();
  const needsApproval = useMemo(() => new Set((waiting.data ?? []).map((item) => item.sessionId)), [waiting.data]);
  const sort = useSortMode();
  const smart = sort === SortMode.Smart;
  const tiers = useAttentionTiers(projectId).data;
  const groups = useMemo(() => groupSessions(sessions.data ?? [], needsApproval, query, { sort, tiers }), [sessions.data, needsApproval, query, sort, tiers]);
  const tierOf = (id: string): AttentionItem | undefined => tiers?.get(id);
  const { menu, handlers, dialogs } = useSessionMenu({ onDeleted: (id) => (id === currentId ? navigate(SESSIONS_ROUTE) : undefined) });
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
        <SessionSection row={row} label={rowLabel} actions={rowActionsList} run={rowRun} menu={rowMenu} currentId={currentId} isRoot={row.id === rootId}>
          {item}
        </SessionSection>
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
          {groups.attention.map((row) => withMenu(row, <AttentionItem row={row} current={isCurrent(row.id)} tier={smart ? tierOf(row.id) : undefined} checkout={checkoutOf(row.id)} />))}
          {groups.rest.map((row) => withMenu(row, <PlainItem row={row} current={isCurrent(row.id)} tier={tierOf(row.id)} showTier={smart} checkout={checkoutOf(row.id)} />))}
        </ul>
      )}
      {dialogs}
    </div>
  );
}
