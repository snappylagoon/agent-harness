import { ChevronRightIcon, Columns2Icon, MoreHorizontalIcon, PanelTopIcon, SquareIcon } from "lucide-react";
import { useState } from "react";

import { ProblemAlert } from "@/components/ProblemAlert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { formatShort } from "../../lib/Format";
import { messageOf } from "../../lib/Errors";
import { DelegateState, assertNever } from "@agent-harness/client-sdk";
import { Link, navigate, pathFor } from "../../router/Router";
import { SESSION_ROUTE } from "../../screens/sessions/paths";
import { ArchivedGroup } from "./ArchivedGroup";
import { DEFAULT_SUB_AGENT_OPEN, SubAgentOpen, subAgentOpenPath } from "./OpenPlacement";
import { MarkIcon, StateBadge } from "./StateBadge";
import { Expand, Load, bodyOf, markOf, stateOf, taskOf, toggled, usageLine } from "./States";
import type { SubAgent } from "./States";
import { useSubAgents } from "./useSubAgents";

// The tree of the sub-agents of a session (shared by the composer's menu and the session settings): an indented row per sub-agent with its
// state, agent, task (two lines), turns, tokens, cost and age. A row opens that child's session; a child that started sub-agents of its own
// has a chevron that reads them when first opened (`sessions.children` of that child), so a deep tree costs a call per opened node.
// A child waiting on a person says "Approval needed" and the badge opens its chat, which shows the ask inline. A click on a row splits the dock to the right and
// opens the child there; the row's "More options" menu offers Open here, Split right and Split down (OpenPlacement.ts). A divider line tells the rows apart.

const MAX_DEPTH = 6;

type Props = {
  readonly sessionId: string;
  /** Called when a link in the tree is followed (the menu closes itself). */
  readonly onNavigate?: () => void;
  readonly depth?: number;
};

function Rows({ sessionId, depth, onNavigate }: Required<Pick<Props, "depth">> & Props) {
  const found = useSubAgents(sessionId);
  if (found.error !== null && found.error !== undefined) {
    return <ProblemAlert message={messageOf(found.error)} />;
  }
  if (found.children.length === 0 && found.archived.length === 0) {
    return found.loaded ? null : <p className="px-2 py-1 text-xs text-muted-foreground">Loading...</p>;
  }
  return (
    <>
      {found.children.length === 0 ? null : (
        <ul className={depth === 0 ? "flex list-none flex-col divide-y divide-border" : "flex list-none flex-col divide-y divide-border border-l pl-2"}>
          {found.children.map((child) => (
            <Row key={child.id} child={child} depth={depth} {...(onNavigate === undefined ? {} : { onNavigate })} />
          ))}
        </ul>
      )}
      <ArchivedGroup archived={found.archived} {...(onNavigate === undefined ? {} : { onNavigate })} />
    </>
  );
}

function Row({ child, depth, onNavigate }: { child: SubAgent; depth: number; onNavigate?: () => void }) {
  const [expand, setExpand] = useState<Expand>(Expand.Collapsed);
  const view = stateOf(child);
  const blocked = view.state === DelegateState.Blocked;
  const reads = expand === Expand.Expanded && child.childCount > 0;
  const below = useSubAgents(reads ? child.id : null);
  const load = !reads ? Load.Idle : below.error !== null && below.error !== undefined ? Load.Failed : below.loaded ? Load.Loaded : Load.Loading;
  const body = bodyOf(child.childCount, expand, load);
  const task = taskOf(child);
  const since = child.startedAt ?? child.createdAt;
  return (
    <li data-slot="sub-agent" data-session={child.id} data-state={view.state} className="py-0.5">
      <div className="group/row flex items-start gap-1">
        {body.kind === "leaf" ? (
          <span aria-hidden className="size-6 shrink-0" />
        ) : (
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
        <Link
          to={subAgentOpenPath(child.id, DEFAULT_SUB_AGENT_OPEN)}
          className="flex min-w-0 flex-1 flex-col gap-0.5 rounded-md px-1.5 py-1 hover:bg-muted focus-visible:bg-muted"
          onClick={onNavigate}
        >
          <span className="flex items-center gap-2">
            {blocked ? (
              <MarkIcon mark={markOf(view)} className="size-3.5 text-amber-700 dark:text-amber-300" />
            ) : (
              <StateBadge view={view} />
            )}
            <span className="truncate text-sm font-medium">{child.agentRef}</span>
            <span className="ml-auto shrink-0 text-xs text-muted-foreground">{formatShort(since)}</span>
          </span>
          <span className="line-clamp-2 break-words text-sm">{task}</span>
          <span className="text-xs text-muted-foreground">{usageLine(child)}</span>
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
        <RowMenu sessionId={child.id} name={child.agentRef} {...(onNavigate === undefined ? {} : { onNavigate })} />
      </div>
      <SubTree body={body} childId={child.id} depth={depth} {...(onNavigate === undefined ? {} : { onNavigate })} />
    </li>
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

function SubTree({ body, childId, depth, onNavigate }: { body: ReturnType<typeof bodyOf>; childId: string; depth: number; onNavigate?: () => void }) {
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
        <div className="pl-5">
          <Rows sessionId={childId} depth={depth + 1} {...(onNavigate === undefined ? {} : { onNavigate })} />
        </div>
      ) : (
        <p className="pl-8 text-xs text-muted-foreground">...</p>
      );
    default:
      return assertNever(body, "node body");
  }
}

/** The sub-agent sessions `sessionId` started, as a tree; nothing when there are none. */
export function SubAgentTree({ sessionId, onNavigate, depth = 0 }: Props) {
  return <Rows sessionId={sessionId} depth={depth} {...(onNavigate === undefined ? {} : { onNavigate })} />;
}
