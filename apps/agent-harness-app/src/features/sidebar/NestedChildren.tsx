import { ChevronDownIcon, GitBranchIcon } from "lucide-react";
import { useId, useState } from "react";

import { DelegateState } from "@agent-harness/client-sdk";
import { navigate, pathFor } from "../../router/Router";
import { SESSION_ROUTE } from "../../screens/sessions/paths";
import { StateDot } from "../attention/StateDot";
import { agentIconOf } from "../layout/TabIcons";
import { StateBadge } from "../subagents/StateBadge";
import { countLabel } from "../subagents/States";
import { useDelegates } from "../subagents/useDelegates";
import { isArchived } from "../sessions/Edit";
import { useFlag } from "../settings/Flags";
import { rowView, stripDot, stripOf } from "./Agents";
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
  const strip = stripOf(children);
  const toggle = (): void => setExpanded((value) => !value);
  return (
    <div className="pb-1">
      {/* One full-width row, the same height open and closed: the state on the left (the branch icon and the count, or the agent icons), the chevron at the far right. A press on any blank part of the row toggles it; the agent buttons keep their own press. The chevron is the keyboard and screen reader control. */}
      <div
        data-slot="sub-agent-strip"
        data-expanded={expanded}
        onClick={toggle}
        className="mx-2 flex h-(--chrome-control-height) cursor-pointer items-center gap-0.5 overflow-hidden rounded-md border border-sidebar-border px-1 hover:bg-sidebar-accent/50"
      >
        {expanded ? (
          <span data-slot="strip-count" className="flex min-w-0 items-center gap-1 px-1 text-xs text-muted-foreground">
            <GitBranchIcon className="size-3" aria-hidden="true" />
            <span className="tabular-nums">{children.length}</span>
          </span>
        ) : (
          <ul aria-label="Sub-agent states" className="flex min-w-0 items-center gap-0.5 overflow-hidden">
            {strip.shown.map((child) => {
              const Icon = agentIconOf(child.name);
              const dot = stripDot(child.view);
              const label = `${child.name}: ${child.label}`;
              return (
                <li key={child.id} className="flex shrink-0">
                  <button
                    type="button"
                    data-slot="strip-agent"
                    data-session={child.id}
                    data-state={child.view.state}
                    aria-label={label}
                    title={label}
                    aria-current={child.id === currentId ? "page" : undefined}
                    onClick={(event) => { event.stopPropagation(); open(child.id, child.name); }}
                    className="relative inline-flex size-6 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-sidebar-accent focus-visible:ring-3 focus-visible:ring-sidebar-ring/50 aria-[current=page]:bg-sidebar-accent aria-[current=page]:text-foreground"
                  >
                    <Icon className="size-3.5" aria-hidden="true" />
                    {dot === null ? null : <StateDot state={dot} className="absolute bottom-0 left-1/2 size-1.5 -translate-x-1/2" />}
                  </button>
                </li>
              );
            })}
            {strip.more > 0 ? <li className="shrink-0 px-0.5 text-xs text-muted-foreground tabular-nums" title={`${strip.more} more sub-agents`}>+{strip.more}</li> : null}
          </ul>
        )}
        <button
          type="button"
          aria-label={`${expanded ? "Collapse" : "Expand"} ${countLabel(children.length)} of ${title}`}
          aria-expanded={expanded}
          aria-controls={listId}
          onClick={(event) => {
            event.stopPropagation();
            toggle();
          }}
          className="ml-auto inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-sidebar-accent focus-visible:ring-3 focus-visible:ring-sidebar-ring/50"
        >
          <ChevronDownIcon className={expanded ? "size-3.5 rotate-180" : "size-3.5"} aria-hidden="true" />
        </button>
      </div>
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
