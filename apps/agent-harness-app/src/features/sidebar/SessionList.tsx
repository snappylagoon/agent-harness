import { FadeText } from "@/components/ui/fade-text";
import { ArrowDownWideNarrowIcon, Loader2Icon, ShieldQuestionIcon, UsersIcon } from "lucide-react";
import type { DragEvent, ReactNode } from "react";
import { createContext, useContext, useMemo } from "react";

import { Skeleton } from "@/components/ui/skeleton";
import { AttentionTier, agentDisplayName, assertNever } from "@agent-harness/client-sdk";
import { cn } from "cn";
import { isCouncilConversation } from "@agent-harness/plugin-council/Ui";
import { LoadState, loadState } from "../../client/LoadState";
import { Link, navigate, pathFor } from "../../router/Router";
import { SESSIONS_ROUTE, SESSION_ROUTE } from "../../screens/sessions/paths";
import { useWaiting } from "../approvals/Approvals";
import { ATTENTION_TEXT, AttentionState } from "../attention/Attention";
import { NeedsYou } from "../attention/NeedsYou";
import { StateDot } from "../attention/StateDot";
import { agentIconOf } from "../layout/TabIcons";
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
import { projectRootCheckout, useProjectBranchList, useProjectWorkspaceList, workspaceCheckout, workspacesBySession } from "../workspaces/ProjectCheckouts";
import type { Checkout } from "../workspaces/ProjectCheckouts";
import { SessionRowTail } from "./SessionRowTail";
import { showGitHistory } from "../surfaces/RightSidebarState";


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

function useRowDrag(sessionId: string): { draggable?: true; onDragStart?: (event: DragEvent<HTMLElement>) => void } {
  const dock = useFlag("dockEnabled");
  return dock ? { draggable: true, onDragStart: (event) => { event.dataTransfer.setData(SESSION_DRAG_MIME, sessionId); event.dataTransfer.effectAllowed = "copyMove"; } } : {};
}

function RowDot({ blocked }: { blocked: boolean }) {
  const dock = useFlag("dockEnabled");
  return dock && blocked ? <StateDot state={AttentionState.NeedsYou} /> : null;
}

const WorkingChildren = createContext<ReadonlySet<string>>(new Set());

const SESSION_LINK = "block pt-1 outline-none after:absolute after:inset-y-0 after:-inset-x-1 after:z-[1] after:rounded-lg focus-visible:after:ring-3 focus-visible:after:ring-sidebar-ring/50";

const SESSION_ROW = "rounded-lg px-1 hover:bg-sidebar-accent/50 has-[[aria-current=page]]:bg-sidebar-accent has-[[aria-haspopup=menu][aria-expanded=true]]:bg-sidebar-accent";

function Secondary({ row, tier, checkout, onHistory }: { row: SessionRow; tier?: AttentionItem; checkout?: Checkout; onHistory?: () => void }) {
  const model = useRowModel(row);
  const owner = ownerLabel(row, useWhoami());
  const agent = agentDisplayName(row.agentRef);
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      {owner === null ? null : <span data-owner-label className="max-w-[25%] truncate text-xs opacity-70">{owner}</span>}
      <span className="flex min-w-0 flex-1 items-center gap-1.5 text-xs opacity-70">
        {agent === "" ? null : <FadeText title={agent} className={model === null ? "min-w-0" : "min-w-0 max-w-[50%]"}>{agent}</FadeText>}
        {model === null ? null : <span className="min-w-0"><ModelText address={model} /></span>}
      </span>
      {tier === undefined ? null : (
        <span data-attention-tier={tier.tier} data-restored={tier.restored ? "true" : undefined} className="max-w-[25%] truncate text-xs">
          {rowTierLabel(tier)}
        </span>
      )}
      <SessionRowTail updatedAt={row.updatedAt} checkout={checkout} onHistory={onHistory} />
    </span>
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

function SessionItem({ row, current, tier, approval = false, showTier = false, checkout, projectId }: {
  row: SessionRow; current: boolean; tier?: AttentionItem; approval?: boolean; showTier?: boolean; checkout?: Checkout; projectId: string | null;
}) {
  const drag = useRowDrag(row.id);
  const subAgentWorking = useContext(WorkingChildren).has(row.id);
  const indicator = approval ? (subAgentWorking ? RowIndicator.Working : RowIndicator.None) : rowIndicatorOf(tier?.tier, current, subAgentWorking);
  const council = isCouncilConversation({ sessionType: row.sessionType ?? "", labels: row.labels });
  const Icon = council ? UsersIcon : agentIconOf(row.agentRef);
  return (
    <div className="min-w-0 pb-1 text-muted-foreground">
      <Tip label={sessionTitle(row)} side="right">
        <Link to={pathFor(SESSION_ROUTE, { id: row.id })} {...drag} aria-current={current ? "page" : undefined} className={cn(SESSION_LINK, "aria-[current=page]:text-foreground")}>
          <span className="flex min-w-0 items-center gap-1.5">
            {approval ? <RowDot blocked /> : null}
            <span className="shrink-0" role={council ? "img" : undefined} aria-label={council ? "Council session" : undefined} title={council ? "Council session" : agentDisplayName(row.agentRef)}>
              <Icon aria-hidden className="size-3.5" />
            </span>
            <FadeText className={cn("min-w-0 flex-1 text-sm", approval && "font-semibold text-foreground", indicator === RowIndicator.DoneUnseen && "font-medium text-foreground")}>{sessionTitle(row)}</FadeText>
            <RowStatus indicator={indicator} />
            {approval ? <>
              <ShieldQuestionIcon className="size-3.5 shrink-0 text-amber-700 dark:text-amber-400" aria-hidden="true" />
              <span className="sr-only">Needs approval</span>
            </> : null}
          </span>
        </Link>
      </Tip>
      <Secondary row={row} tier={showTier ? tier : undefined} checkout={checkout}
        onHistory={projectId === null ? undefined : () => showGitHistory({ projectId, sessionId: row.id, title: sessionTitle(row) })} />
    </div>
  );
}

function SessionSection({ row, label, actions, run, menu, currentId, isRoot, checkoutOf, children: item }: { row: SessionRow; label: string; actions: readonly RowAction[]; run: (action: RowAction) => void; menu: (onOpenChange: (open: boolean) => void) => ReactNode; currentId: string | null; isRoot: boolean; checkoutOf: (id: string) => Checkout | undefined; children: ReactNode }) {
  const reveal = useRowReveal();
  const disclosure = useNestedDisclosure(row.id, isRoot);
  const title = sessionTitle(row);
  const working = workingSessionsOf(disclosure.query.data ?? []);
  const menuOpenChange = (open: boolean): void => {
    reveal.onMenuOpenChange(open);
  };
  return (
    <div data-slot="session-section" className={SESSION_ROW}>
      <RowContextMenu className={cn("relative", disclosure.hasChildren ? REVEAL_ROW_WIDE : REVEAL_ROW)} rowProps={reveal.rowProps} label={label} actions={actions} run={run}>
        <WorkingChildren.Provider value={working}>{item}</WorkingChildren.Provider>
        {disclosure.hasChildren ? <SubAgentToggle disclosure={disclosure} title={title} /> : null}
        <div className={cn("relative z-10", REVEAL_CELL)} data-reveal={reveal.revealed}>
          {menu(menuOpenChange)}
        </div>
      </RowContextMenu>
      <NestedChildren rootId={row.id} currentId={currentId} disclosure={disclosure} showStatus={isRoot} checkoutOf={checkoutOf} />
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
        <SessionSection row={row} label={rowLabel} actions={rowActionsList} run={rowRun} menu={rowMenu} currentId={currentId} isRoot={row.id === rootId} checkoutOf={checkoutOf}>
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
          {groups.attention.map((row) => withMenu(row, <SessionItem approval row={row} projectId={projectId} current={isCurrent(row.id)} tier={tierOf(row.id)} showTier={smart} checkout={checkoutOf(row.id)} />))}
          {groups.rest.map((row) => withMenu(row, <SessionItem row={row} projectId={projectId} current={isCurrent(row.id)} tier={tierOf(row.id)} showTier={smart} checkout={checkoutOf(row.id)} />))}
        </ul>
      )}
      {dialogs}
    </div>
  );
}
