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
import { DelegateState, assertNever } from "@agent-harness/client-sdk";
import { Link, navigate, pathFor } from "../../router/Router";
import { SESSION_ROUTE } from "../../screens/sessions/paths";
import { useClient } from "../../client/ClientProvider";
import { gitBranchesApi } from "../../client/GitBranches";
import { keys } from "../../client/Query";
import { agentIconOf } from "../layout/TabIcons";
import { DEFAULT_SUB_AGENT_OPEN, SubAgentOpen, subAgentOpenPath } from "./OpenPlacement";
import { MarkIcon, StateBadge } from "./StateBadge";
import { Expand, Load, bodyOf, markOf, stateOf, taskOf, toggled, usageLine } from "./States";
import type { SubAgent } from "./States";
import { useSubAgents } from "./useSubAgents";
import { subAgentActivity } from "./Rows";
import { useChildTurns } from "./useChildTurns";

// The tree of the sub-agents of a session (shared by the composer's menu and the session settings): an indented row per sub-agent with its
// role icon, task, state, turns, tokens, cost and age. Popup rows also show the parent, branch and current action.
// A row opens that child's session; a child that started sub-agents of its own
// has a chevron that reads them when first opened (`sessions.children` of that child), so a deep tree costs a call per opened node.
// A child waiting on a person says "Approval needed" and the badge opens its chat, which shows the ask inline. A click on a row splits the dock to the right and
// opens the child there; the row's "More options" menu offers Open here, Split right and Split down (OpenPlacement.ts).

const MAX_DEPTH = 6;

type Props = {
  readonly sessionId: string;
  /** Called when a link in the tree is followed (the menu closes itself). */
  readonly onNavigate?: () => void;
  readonly depth?: number;
  readonly showDetails?: boolean;
};

function Rows({ sessionId, depth, onNavigate, showDetails = false }: Required<Pick<Props, "depth">> & Props) {
  const found = useSubAgents(sessionId);
  const client = useClient();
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
    <ul className={depth === 0 ? "flex list-none flex-col" : "ml-3 flex list-none flex-col border-l border-border pl-2"}>
      {found.children.map((child) => (
        <Row key={child.id} child={child} depth={depth} parentTitle={parentTitle} onNavigate={onNavigate} />
      ))}
    </ul>
  );
}

function Row({ child, depth, parentTitle, onNavigate }: { child: SubAgent; depth: number; parentTitle: string | undefined; onNavigate?: (() => void) | undefined }) {
  const [expand, setExpand] = useState<Expand>(Expand.Collapsed);
  const view = stateOf(child);
  const blocked = view.state === DelegateState.Blocked;
  const reads = expand === Expand.Expanded && child.childCount > 0;
  const below = useSubAgents(reads ? child.id : null);
  const load = !reads ? Load.Idle : below.error !== null && below.error !== undefined ? Load.Failed : below.loaded ? Load.Loaded : Load.Loading;
  const body = bodyOf(child.childCount, expand, load);
  const task = taskOf(child);
  const since = child.startedAt ?? child.createdAt;
  const Icon = agentIconOf(child.agentRef);
  return (
    <li data-slot="sub-agent" data-session={child.id} data-state={view.state} className="py-0.5">
      <div className="group/row flex items-start gap-1">
        <Link
          to={subAgentOpenPath(child.id, DEFAULT_SUB_AGENT_OPEN)}
          className="flex min-w-0 flex-1 flex-col gap-1 rounded-lg px-2 py-1.5 hover:bg-muted focus-visible:bg-muted"
          onClick={onNavigate}
        >
          <span className="flex min-w-0 items-center gap-2">
            <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            <span className="truncate text-sm font-medium">{child.agentRef}</span>
            <FadeText title={task} className="min-w-0 flex-1 text-xs text-muted-foreground">{task}</FadeText>
            <span className="ml-auto shrink-0 text-xs text-muted-foreground">{formatShort(since)}</span>
          </span>
          {parentTitle === undefined ? null : <RowDetails childId={child.id} parentTitle={parentTitle} working={view.state === DelegateState.Working} />}
          <span className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-xs text-muted-foreground">
            <span>{usageLine(child)}</span>
            {blocked ? <MarkIcon mark={markOf(view)} className="size-3.5 text-amber-700 dark:text-amber-300" /> : <StateBadge view={view} />}
          </span>
        </Link>
        {blocked ? (
          <Link
            to={pathFor(SESSION_ROUTE, { id: child.id })}
            aria-label={`Approval needed: open the chat of ${child.agentRef}`}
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
            aria-label={`${expand === Expand.Expanded ? "Collapse" : "Expand"} the sub-agents of ${task}`}
            onClick={() => setExpand(toggled(expand))}
          >
            <ChevronRightIcon className={expand === Expand.Expanded ? "rotate-90 transition-transform" : "transition-transform"} />
          </Button>
        )}
        <RowMenu sessionId={child.id} name={child.agentRef} {...(onNavigate === undefined ? {} : { onNavigate })} />
      </div>
      <SubTree body={body} childId={child.id} depth={depth} showDetails={parentTitle !== undefined} onNavigate={onNavigate} />
    </li>
  );
}

function RowDetails({ childId, parentTitle, working }: { childId: string; parentTitle: string; working: boolean }) {
  const client = useClient();
  const { data } = useQuery({
    queryKey: keys.sessions.gitBranches(childId),
    queryFn: () => gitBranchesApi(client).list({ sessionId: childId }),
    retry: false,
  });
  const branches = [...new Set(data?.repos.flatMap((repo) => repo.current === null ? [] : [repo.current]))].join(", ");
  const turns = useChildTurns(childId, working, working);
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
      <FadeText title={parentTitle} className="min-w-0 max-w-full">Parent: {parentTitle}</FadeText>
      {branches === "" ? null : <span className="flex min-w-0 max-w-full items-center gap-1">
        <GitBranchIcon aria-hidden className="size-3 shrink-0" />
        <FadeText title={branches} className="min-w-0">{branches}</FadeText>
      </span>}
      {working && turns.length > 0 ? <span className="min-w-0 truncate">{subAgentActivity(turns)}</span> : null}
    </span>
  );
}

/** The "More options" button of a row: where its session opens. Shown on hover and focus, always where there is no hover (as in the sidebar's rows). */
function RowMenu({ sessionId, name, onNavigate }: { sessionId: string; name: string; onNavigate?: () => void }) {
  const open = (placement: SubAgentOpen): void => {
    navigate(subAgentOpenPath(sessionId, placement));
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
      return <ProblemAlert message="The sub-agents of this one could not be read." />;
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

/** The sub-agent sessions `sessionId` started, as a tree; nothing when there are none. */
export function SubAgentTree({ sessionId, onNavigate, depth = 0, showDetails = false }: Props) {
  return <Rows sessionId={sessionId} depth={depth} showDetails={showDetails} {...(onNavigate === undefined ? {} : { onNavigate })} />;
}
