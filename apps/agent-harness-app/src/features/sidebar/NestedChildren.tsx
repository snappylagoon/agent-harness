import { cn } from "cn";
import { ChevronDownIcon } from "lucide-react";
import { useCallback, useId, useState } from "react";

import { DelegateState as SubagentState } from "@agent-harness/client-sdk";
import type { SessionActivity } from "@agent-harness/protocol";
import { ACTIVITY_LABEL, ActivitySpinner } from "../activity/Spinners";
import type { ActivityMap } from "../activity/useActivity";
import { AttentionState } from "../attention/Attention";
import { useFocusedChatSession, useResolvedWorkspace } from "../navigation/WorkspaceNavigation";
import { StateDot } from "../attention/StateDot";
import { agentIconOf } from "../layout/TabIcons";
import { MarkIcon } from "../subagents/StateBadge";
import { Mark, countLabel, shownState } from "../subagents/States";
import { useSubagents } from "../subagents/useSubagents";
import { isArchived } from "../sessions/Edit";
import { useFlag } from "../settings/Flags";
import { rowView, stripDot, stripOf } from "./Agents";
import { DisclosureChoice, DisclosureEventKind, disclosureTransition, isExpanded } from "./Disclosure";
import type { Disclosure, DisclosureEvent } from "./Disclosure";
import { useRowActionRunner } from "./RowActions";
import { RowContextMenu } from "./RowContextMenu";
import { RowAction, RowKind, rowActions } from "./RowMenu";
import { RowIndicator } from "./Grouping";
import { RowModelMark, RowStatus } from "./SessionRow";
import { Tip } from "./Tip";
import type { AgentRowView } from "./Agents";
import { SessionRowCheckout, SessionRowTime } from "./SessionRowTail";
import type { Checkout } from "../workspaces/ProjectCheckouts";


export type NestedDisclosure = {
  readonly query: ReturnType<typeof useSubagents>;
  readonly children: readonly AgentRowView[];
  readonly expanded: boolean;
  readonly toggle: () => void;
  readonly press: () => void;
  readonly listId: string;
  readonly hasChildren: boolean;
};

export function useNestedDisclosure(rootId: string, defaultExpanded = true, selected?: string | null): NestedDisclosure {
  const query = useSubagents({ sessionId: rootId });
  const children = (query.data ?? []).filter((item) => !isArchived(item)).map(rowView);
  const [stored, setStored] = useState<Disclosure>({ choice: DisclosureChoice.Default, selected: selected ?? null });
  const state = disclosureTransition(stored, { kind: DisclosureEventKind.SelectionChanged, selected });
  if (state !== stored) setStored(state);
  const expanded = isExpanded(state, defaultExpanded);
  const listId = useId();
  const send = useCallback((event: DisclosureEvent): void => setStored((current) => disclosureTransition(current, event)), []);
  const toggle = useCallback((): void => send({ kind: DisclosureEventKind.Toggled, byDefault: defaultExpanded }), [send, defaultExpanded]);
  const press = useCallback((): void => send({ kind: DisclosureEventKind.Pressed }), [send]);
  const settled = children.length > 0 && !query.isPending && !(query.isError && query.data === undefined);
  return { query, children, expanded, toggle, press, listId, hasChildren: settled };
}

export function SubAgentToggle({ disclosure, title }: { disclosure: NestedDisclosure; title: string }) {
  if (!disclosure.hasChildren) {
    return null;
  }
  const { expanded, toggle, listId, children } = disclosure;
  const name = `${expanded ? "Collapse" : "Expand"} ${countLabel(children.length)} of ${title}`;
  return (
    <Tip label={expanded ? "Hide subagents" : "Show subagents"} side="top">
      <button
        type="button"
        data-slot="subagent-toggle"
        aria-label={name}
        aria-expanded={expanded}
        aria-controls={listId}
        onClick={toggle}
        className="relative z-10 inline-flex size-(--chrome-control-height) shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-sidebar-accent/50 hover:text-foreground focus-visible:ring-3 focus-visible:ring-sidebar-ring/50"
      >
        <ChevronDownIcon className={expanded ? "size-4 rotate-180" : "size-4"} aria-hidden="true" />
      </button>
    </Tip>
  );
}

/** A subagent row's state, drawn as a session row draws it: a spinner or a dot, never a pill. An ask or a failed end keeps its own icon. */
function SubAgentStatus({ view, activity }: { view: AgentRowView["view"]; activity: SessionActivity | undefined }) {
  const shown = shownState(view, activity);
  const marked = shown.mark === Mark.Shield || shown.mark === Mark.Cross || shown.mark === Mark.Ban;
  const indicator = activity ?? (view.state === SubagentState.Done ? RowIndicator.DoneUnseen : RowIndicator.None);
  return (
    <span data-slot="subagent-state" data-state={view.state} className="flex shrink-0 items-center gap-1 has-[>:not(.sr-only)]:pl-1.5">
      {marked ? (
        <span role="img" aria-label={shown.label} title={shown.label} className="inline-flex size-4 items-center justify-center">
          <MarkIcon mark={shown.mark} className={shown.mark === Mark.Shield ? "size-3.5 text-amber-700 dark:text-amber-400" : shown.mark === Mark.Cross ? "size-3.5 text-destructive" : "size-3.5"} />
        </span>
      ) : null}
      <RowStatus indicator={indicator} />
      {!marked && indicator === RowIndicator.None ? <span className="sr-only">{shown.label}</span> : null}
    </span>
  );
}

export function NestedChildren({ rootId, currentId, title, disclosure, showStatus = true, checkoutOf, activity }: { activity: ActivityMap; rootId: string; currentId: string | null; title: string; disclosure: NestedDisclosure; showStatus?: boolean; checkoutOf?: (id: string) => Checkout | undefined }) {
  const { query, children, expanded, toggle, listId } = disclosure;
  const dock = useFlag("dockEnabled");
  const run = useRowActionRunner();
  const workspace = useResolvedWorkspace();
  const focusedChatId = useFocusedChatSession();
  const focusedId = workspace?.selection.kind === "session" ? focusedChatId ?? null : currentId;
  if (query.isPending) {
    return showStatus ? <p role="status" className="px-4 py-1 text-xs text-muted-foreground">Loading subagents...</p> : null;
  }
  if (query.isError && query.data === undefined) {
    return showStatus ? <p role="alert" className="px-4 py-1 text-xs text-destructive">Subagents could not be loaded.</p> : null;
  }
  if (children.length === 0) {
    return showStatus && query.isError ? <p role="alert" className="px-4 py-1 text-xs text-destructive">Subagents could not be refreshed.</p> : null;
  }
  const open = (id: string): void => {
    // Opening another session changes the selection; pressing the open one only shows here.
    if (id === focusedId) disclosure.press();
    run(RowAction.Open, { id, rootId });
  };
  const strip = stripOf(children);
  return (
    <div className="pb-1">
      { }
      <div
        data-slot="subagent-strip"
        data-expanded={expanded}
        onClick={toggle}
        className="flex h-(--chrome-control-height) cursor-pointer items-center gap-0.5 overflow-hidden rounded-md hover:bg-sidebar-accent/50"
      >
        <ul aria-label="Subagent states" className="flex min-w-0 items-center gap-0.5 overflow-hidden">
          {strip.shown.map((child) => {
            const Icon = agentIconOf(child.name);
            const work = activity.get(child.id);
            const dot = stripDot(child.view, work);
            const said = [shownState(child.view, work).label, work === undefined ? "" : ACTIVITY_LABEL[work]];
            const label = `${child.name}: ${[...new Set(said)].filter((one) => one !== "").join(", ")}`;
            return (
              <li key={child.id} className="flex shrink-0">
                <Tip label={label}>
                <button
                  type="button"
                  data-slot="strip-agent"
                  data-session={child.id}
                  data-state={child.view.state}
                  aria-label={label}
                  aria-current={child.id === focusedId ? "page" : undefined}
                  onClick={(event) => { event.stopPropagation(); open(child.id); }}
                  className="relative inline-flex size-6 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-sidebar-accent focus-visible:ring-3 focus-visible:ring-sidebar-ring/50 aria-[current=page]:bg-sidebar-accent aria-[current=page]:text-foreground"
                >
                  <Icon className="size-3.5" aria-hidden="true" />
                  {work === undefined ? null : <ActivitySpinner activity={work} className="absolute right-0 bottom-0 size-2.5" size={10} />}
                  {dot === null ? null : <StateDot state={dot} className={cn("absolute right-0 size-1.5", work === undefined ? "bottom-0" : "top-0")} />}
                </button>
                </Tip>
              </li>
            );
          })}
          {strip.more > 0 ? <Tip label={`${strip.more} more subagents`}><li className="shrink-0 px-0.5 text-xs text-muted-foreground tabular-nums">+{strip.more}</li></Tip> : null}
        </ul>
        <div className="ml-auto shrink-0" onClick={(event) => event.stopPropagation()}>
          <SubAgentToggle disclosure={disclosure} title={title} />
        </div>
      </div>
      {query.isError ? <p role="alert" className="px-4 py-1 text-xs text-destructive">Subagents could not be refreshed.</p> : null}
      <ul id={listId} aria-label="Subagents" hidden={!expanded} className={expanded ? "ml-3 flex flex-col pt-1" : "hidden"}>
        {expanded ? children.map((child) => (
          <li key={child.id} data-slot="nested-agent" data-session={child.id} data-state={child.view.state} className="relative pl-4 before:absolute before:top-0 before:bottom-0 before:left-0 before:border-l before:border-sidebar-border last:before:hidden after:absolute after:top-0 after:left-0 after:h-4 after:w-3 after:rounded-bl-lg after:border-b after:border-l after:border-sidebar-border">
            <RowContextMenu
              label={`Actions for ${child.name}`}
              actions={rowActions(RowKind.SubAgent, { dock, running: child.view.state === SubagentState.Working || child.view.state === SubagentState.Blocked, unseen: child.view.state === SubagentState.Done })}
              run={(action) => run(action, { id: child.id, rootId })}
            >
            <button
              type="button"
              aria-current={child.id === focusedId ? "page" : undefined}
              onClick={() => open(child.id)}
              className="group/session-row flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-xs text-muted-foreground outline-none hover:bg-sidebar-accent focus-visible:ring-3 focus-visible:ring-sidebar-ring/50 aria-[current=page]:bg-sidebar-accent aria-[current=page]:font-medium aria-[current=page]:text-foreground"
            >
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate">{child.name}</span>
                <span className="flex min-w-0 items-center gap-1.5">
                  <span className="flex min-w-0 flex-1 items-center gap-1.5 text-muted-foreground">
                    {child.model === null || child.model === "" ? null : <RowModelMark model={child.model} />}
                    <SessionRowCheckout checkout={checkoutOf?.(child.id)} />
                  </span>
                  <span className="flex shrink-0 items-center">
                    <SessionRowTime updatedAt={child.updatedAt} />
                    <SubAgentStatus view={child.view} activity={activity.get(child.id)} />
                  </span>
                </span>
              </span>
            </button>
            </RowContextMenu>
          </li>
        )) : null}
      </ul>
    </div>
  );
}
