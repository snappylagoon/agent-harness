import { ChevronRightIcon, Columns2Icon, GitBranchIcon, MoreHorizontalIcon, PanelTopIcon, SquareIcon } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { ProblemAlert } from "@/components/ProblemAlert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { FadeText } from "@/components/ui/fade-text";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { formatShort } from "../../lib/Format";
import { messageOf } from "../../lib/Errors";
import { DelegateState as SubagentState, assertNever } from "@agent-harness/client-sdk";
import { Link, navigate } from "../../router/Router";
import { workspaceLayoutScope } from "../navigation/Routes";
import { useResolvedWorkspace } from "../navigation/WorkspaceNavigation";
import { SessionActivityStatus } from "../activity/Spinners";
import { useSessionActivity } from "../activity/useActivity";
import { useClient } from "../../client/ClientProvider";
import { gitBranchesApi } from "../../client/GitBranches";
import { keys } from "../../client/Query";
import { agentIconOf } from "../layout/TabIcons";
import { DEFAULT_SUB_AGENT_OPEN, SubAgentOpen, subAgentOpenPath } from "./OpenPlacement";
import type { SessionActivity } from "@agent-harness/protocol";
import { MarkIcon, StateBadge } from "./StateBadge";
import { Expand, Load, bodyOf, markOf, stateOf, taskOf, toggled, usageLine } from "./States";
import type { SubAgent } from "./States";
import { useChildSubagents } from "./useChildSubagents";
import { subAgentActivity } from "./Rows";
import { useNearScroll } from "../markdown/useNearScroll";
import { useChildTurns } from "./useChildTurns";


const MAX_DEPTH = 6;

type Props = {
  readonly sessionId: string;
  readonly onNavigate?: () => void;
  readonly depth?: number;
  readonly showDetails?: boolean;
};

const MENU_PAGE = 8;

function Rows({ sessionId, depth, onNavigate, showDetails = false }: Required<Pick<Props, "depth">> & Props) {
  const found = useChildSubagents(sessionId);
  const [page, setPage] = useState(0);
  const paged = showDetails && found.children.length > MENU_PAGE;
  const last = Math.max(0, Math.ceil(found.children.length / MENU_PAGE) - 1);
  const current = Math.min(page, last);
  const start = current * MENU_PAGE;
  const visible = paged ? found.children.slice(start, start + MENU_PAGE) : found.children;
  const client = useClient();
  const activity = useSessionActivity();
  const parent = useQuery({
    queryKey: keys.sessions.get(sessionId),
    queryFn: () => client.sessions.get({ sessionId }),
    enabled: showDetails && found.children.length > 0,
    retry: false,
  });
  const parentTitle = showDetails ? parent.data?.session.title?.trim() || "Untitled session" : undefined;
  if (found.error !== null && found.error !== undefined) {
    return <ProblemAlert message={messageOf(found.error)} />;
  }
  if (found.children.length === 0) {
    return found.loaded ? null : <p className="px-2 py-1 text-xs text-muted-foreground">Loading...</p>;
  }
  return (
    <>
      {paged && (
        <div className="flex items-center justify-between gap-2 text-xs">
          <Button type="button" size="sm" variant="ghost" disabled={current === 0} onClick={() => setPage(current - 1)}>Previous</Button>
          <span aria-live="polite">{start + 1} - {start + visible.length} of {found.children.length}</span>
          <Button type="button" size="sm" variant="ghost" disabled={current === last} onClick={() => setPage(current + 1)}>Next</Button>
        </div>
      )}
      <ul className={depth === 0 ? "flex list-none flex-col" : "ml-3 flex list-none flex-col border-l border-border pl-2"}>
        {visible.map((child) => (
          <Row key={child.id} compact={paged} child={child} activity={activity.get(child.id)} depth={depth} parentTitle={parentTitle} onNavigate={onNavigate} />
        ))}
      </ul>
    </>
  );
}

function Row({ child, compact, activity, depth, parentTitle, onNavigate }: { compact: boolean; child: SubAgent; activity: SessionActivity | undefined; depth: number; parentTitle: string | undefined; onNavigate?: (() => void) | undefined }) {
  const workspace = useResolvedWorkspace();
  const scope = workspace === null ? undefined : workspaceLayoutScope(workspace);
  const [details, setDetails] = useState<Expand>(Expand.Collapsed);
  const [expand, setExpand] = useState<Expand>(Expand.Collapsed);
  const view = stateOf(child);
  const blocked = view.state === SubagentState.Blocked;
  const reads = expand === Expand.Expanded && child.childCount > 0;
  const below = useChildSubagents(reads ? child.id : null);
  const load = !reads ? Load.Idle : below.error !== null && below.error !== undefined ? Load.Failed : below.loaded ? Load.Loaded : Load.Loading;
  const body = bodyOf(child.childCount, expand, load);
  const task = taskOf(child);
  const since = child.startedAt ?? child.createdAt;
  const name = child.labels.subagent_name ?? child.agentRef;
  const Icon = agentIconOf(child.agentRef);
  return (
    <li data-slot="subagent" data-session={child.id} data-state={view.state} className="py-0.5">
      <div className="group/row flex items-start gap-1">
        <Link
          to={subAgentOpenPath(child.id, DEFAULT_SUB_AGENT_OPEN, scope)}
          className="flex min-w-0 flex-1 flex-col gap-1 rounded-lg px-2 py-1.5 hover:bg-muted focus-visible:bg-muted"
          onClick={onNavigate}
        >
          <span className="flex min-w-0 items-center gap-2">
            <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            <span className="truncate text-sm font-medium">{name}</span>
            <FadeText title={task} className="min-w-0 flex-1 text-xs text-muted-foreground">{task}</FadeText>
            <span className="ml-auto shrink-0 text-xs text-muted-foreground">{formatShort(since)}</span>
          </span>
          {parentTitle === undefined || (compact && details === Expand.Collapsed) ? null : <RowDetails childId={child.id} parentTitle={parentTitle} working={view.state === SubagentState.Working} />}
          <span className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-xs text-muted-foreground">
            <span>{usageLine(child)}</span>
            {blocked ? (
              <span className="flex items-center gap-1">
                <MarkIcon mark={markOf(view)} className="size-3.5 text-amber-700 dark:text-amber-300" />
                <SessionActivityStatus activity={activity} />
              </span>
            ) : <StateBadge view={view} activity={activity} />}
          </span>
        </Link>
        {blocked ? (
          <Link
            to={subAgentOpenPath(child.id, SubAgentOpen.Here, scope)}
            aria-label={`Approval needed: open the chat of ${name}`}
            className="mt-1 shrink-0 rounded-4xl focus-visible:ring-[3px] focus-visible:ring-ring/50"
            onClick={onNavigate}
          >
            <Badge variant="outline" className="border-amber-500/50 bg-amber-500/10 text-amber-800 dark:text-amber-300">
              Approval needed
            </Badge>
          </Link>
        ) : null}
        {body.kind === "leaf" ? null : (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            className="mt-1 shrink-0"
            aria-expanded={expand === Expand.Expanded}
            aria-label={`${expand === Expand.Expanded ? "Collapse" : "Expand"} the subagents of ${task}`}
            onClick={() => setExpand(toggled(expand))}
          >
            <ChevronRightIcon className={expand === Expand.Expanded ? "rotate-90 transition-transform" : "transition-transform"} />
          </Button>
        )}
        {compact && <Button type="button" size="xs" variant="ghost" aria-expanded={details === Expand.Expanded}
          onClick={() => setDetails(toggled(details))}>Details</Button>}
        <RowMenu sessionId={child.id} name={name} {...(onNavigate === undefined ? {} : { onNavigate })} />
      </div>
      <SubTree body={body} childId={child.id} depth={depth} showDetails={parentTitle !== undefined} onNavigate={onNavigate} />
    </li>
  );
}

function RowDetails({ childId, parentTitle, working }: { childId: string; parentTitle: string; working: boolean }) {
  const client = useClient();
  const [observe, near] = useNearScroll();
  const { data } = useQuery({
    enabled: near,
    queryKey: keys.sessions.gitBranches(childId),
    queryFn: () => gitBranchesApi(client).list({ sessionId: childId }),
    retry: false,
  });
  const branches = [...new Set(data?.repos.flatMap((repo) => repo.current === null ? [] : [repo.current]))].join(", ");
  const turns = useChildTurns(childId, near && working, working);
  return (
    <span ref={observe} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
      <FadeText title={parentTitle} className="min-w-0 max-w-full">Parent: {parentTitle}</FadeText>
      {branches === "" ? null : <span className="flex min-w-0 max-w-full items-center gap-1">
        <GitBranchIcon aria-hidden className="size-3 shrink-0" />
        <FadeText title={branches} className="min-w-0">{branches}</FadeText>
      </span>}
      {working && turns.length > 0 ? <span className="min-w-0 truncate">{subAgentActivity(turns)}</span> : null}
    </span>
  );
}

function RowMenu({ sessionId, name, onNavigate }: { sessionId: string; name: string; onNavigate?: () => void }) {
  const workspace = useResolvedWorkspace();
  const scope = workspace === null ? undefined : workspaceLayoutScope(workspace);
  const open = (placement: SubAgentOpen): void => {
    navigate(subAgentOpenPath(sessionId, placement, scope));
    onNavigate?.();
  };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={`More options for ${name}`}
        className="mt-1 inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:opacity-100 focus-visible:ring-3 focus-visible:ring-ring/50 aria-expanded:bg-muted aria-expanded:opacity-100 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-focus-within/row:opacity-100 [@media(hover:hover)]:group-hover/row:opacity-100"
      >
        <MoreHorizontalIcon className="size-4" aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent side="bottom" align="end" className="w-40">
        <DropdownMenuItem onClick={() => open(SubAgentOpen.Here)}><SquareIcon />Open here</DropdownMenuItem>
        <DropdownMenuItem onClick={() => open(SubAgentOpen.Right)}><Columns2Icon />Split right</DropdownMenuItem>
        <DropdownMenuItem onClick={() => open(SubAgentOpen.Below)}><PanelTopIcon />Split down</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function SubTree({ body, childId, depth, showDetails, onNavigate }: { body: ReturnType<typeof bodyOf>; childId: string; depth: number; showDetails: boolean; onNavigate?: (() => void) | undefined }) {
  switch (body.kind) {
    case "leaf":
    case "collapsed":
      return null;
    case "loading":
      return <p className="pl-8 text-xs text-muted-foreground">Loading...</p>;
    case "failed":
      return <ProblemAlert message="The subagents of this one could not be read." />;
    case "open":
      return depth + 1 < MAX_DEPTH ? (
        <div className="pl-1">
          <Rows sessionId={childId} depth={depth + 1} showDetails={showDetails} {...(onNavigate === undefined ? {} : { onNavigate })} />
        </div>
      ) : (
        <p className="pl-8 text-xs text-muted-foreground">...</p>
      );
    default:
      return assertNever(body, "node body");
  }
}

export function SubAgentTree({ sessionId, onNavigate, depth = 0, showDetails = false }: Props) {
  return <Rows key={sessionId} sessionId={sessionId} depth={depth} showDetails={showDetails} {...(onNavigate === undefined ? {} : { onNavigate })} />;
}
