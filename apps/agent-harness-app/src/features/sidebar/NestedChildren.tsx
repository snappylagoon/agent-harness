import { ChevronDownIcon, GitBranchIcon } from "lucide-react";
import { useId, useState } from "react";

import { DelegateState } from "@agent-harness/client-sdk";
import { navigate, pathFor } from "../../router/Router";
import { SESSION_ROUTE } from "../../screens/sessions/paths";
import { StateBadge } from "../subagents/StateBadge";
import { countLabel, rollup } from "../subagents/States";
import { useDelegates } from "../subagents/useDelegates";
import { isArchived } from "../sessions/Edit";
import { useFlag } from "../settings/Flags";
import { rowView } from "./Agents";
import { useRowActionRunner } from "./RowActions";
import { RowContextMenu } from "./RowContextMenu";
import { RowKind, rowActions } from "./RowMenu";

// Shared by the Chats and Projects lists. Only the visible root reads its whole delegate tree; the disclosure is a sibling of the parent link.

export function NestedChildren({ rootId, currentId, title }: { rootId: string; currentId: string | null; title: string }) {
  const query = useDelegates({ sessionId: rootId });
  const children = (query.data ?? []).filter((item) => !isArchived(item)).map(rowView);
  const [expanded, setExpanded] = useState(true);
  const listId = useId();
  const dock = useFlag("dockEnabled");
  const run = useRowActionRunner();
  if (query.isPending) {
    return <p role="status" className="px-4 py-1 text-xs text-muted-foreground">Loading sub-agents...</p>;
  }
  if (query.isError && query.data === undefined) {
    return <p role="alert" className="px-4 py-1 text-xs text-destructive">Sub-agents could not be loaded.</p>;
  }
  if (children.length === 0) {
    return query.isError ? <p role="alert" className="px-4 py-1 text-xs text-destructive">Sub-agents could not be refreshed.</p> : null;
  }
  const open = (childId: string, name: string): void => {
    navigate(pathFor(SESSION_ROUTE, { id: childId }));
  };
  const state = rollup(children.map((child) => child.view));
  return (
    <div className="pb-1">
      <button
        type="button"
        aria-label={`${expanded ? "Collapse" : "Expand"} ${countLabel(children.length)} of ${title}`}
        aria-expanded={expanded}
        aria-controls={listId}
        onClick={(event) => {
          event.stopPropagation();
          setExpanded((value) => !value);
        }}
        className="ml-2 inline-flex items-center gap-1 rounded-md border border-sidebar-border px-1.5 py-0.5 text-xs text-muted-foreground outline-none hover:bg-sidebar-accent focus-visible:ring-3 focus-visible:ring-sidebar-ring/50"
      >
        <GitBranchIcon className="size-3" aria-hidden="true" />
        <span className="tabular-nums">{children.length}</span>
        <ChevronDownIcon className={expanded ? "size-3" : "size-3 -rotate-90"} aria-hidden="true" />
      </button>
      {!expanded && state !== null ? <span className="ml-2"><StateBadge view={state} /></span> : null}
      {query.isError ? <p role="alert" className="px-4 py-1 text-xs text-destructive">Sub-agents could not be refreshed.</p> : null}
      <ul id={listId} aria-label="Sub-agents" hidden={!expanded} className={expanded ? "ml-5 flex flex-col pt-1" : "hidden"}>
        {expanded ? children.map((child) => (
          <li key={child.id} data-slot="nested-agent" data-session={child.id} data-state={child.view.state} className="relative pl-4 before:absolute before:top-0 before:bottom-0 before:left-0 before:border-l before:border-sidebar-border last:before:hidden after:absolute after:top-0 after:left-0 after:h-4 after:w-3 after:rounded-bl-lg after:border-b after:border-l after:border-sidebar-border">
            <RowContextMenu
              label={`Actions for ${child.name}`}
              actions={rowActions(RowKind.SubAgent, { dock, running: child.view.state === DelegateState.Working || child.view.state === DelegateState.Blocked, unseen: child.view.state === DelegateState.Done })}
              run={(action) => run(action, { id: child.id, rootId })}
            >
            <button
              type="button"
              aria-current={child.id === currentId ? "page" : undefined}
              onClick={() => open(child.id, child.name)}
              className="flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-xs text-muted-foreground outline-none hover:bg-sidebar-accent focus-visible:ring-3 focus-visible:ring-sidebar-ring/50 aria-[current=page]:bg-sidebar-accent aria-[current=page]:text-foreground"
            >
              <span className="min-w-0 flex-1 truncate">{child.name}</span>
              <StateBadge view={child.view} />
            </button>
            </RowContextMenu>
          </li>
        )) : null}
      </ul>
    </div>
  );
}
