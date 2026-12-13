import { useQuery, useQueryClient } from "@tanstack/react-query";
import { BanIcon, CheckIcon, CircleDotIcon, ClockIcon, FilterIcon, LoaderCircleIcon, MessageSquareIcon, ShieldAlertIcon, XIcon } from "lucide-react";
import { useMemo, useState, useSyncExternalStore } from "react";

import { DelegateState } from "@agent-harness/client-sdk";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { messageOf } from "../../lib/Errors";
import { Link, navigate, pathFor } from "../../router/Router";
import { CHAT_TAB_ID, sessionTabId } from "../tabs/Tabs";
import { openAgentSession, showChatTab, useChatTabs } from "../tabs/useChatTabs";
import { SESSION_ROUTE } from "../../screens/sessions/paths";
import { Mark } from "../subagents/States";
import { useDelegates, useDelegatesOfRoot } from "../subagents/useDelegates";
import { FILTER_LABELS, FILTER_STATES, allStates, countStates, filterAgents, hiddenCount, rowView, sortAgents, toggleState } from "./Agents";
import type { AgentRowView } from "./Agents";

// The Agents pane of the sidebar (docs/specs/PROJECT_WORKSPACE_PLAN.md, 3.4): the agents the open chat delegated to, or with the switch every
// agent of the project, each with its state as a mark AND a word. A row opens the agent's chat and marks it seen; a blocked row opens the
// approval it waits on. The list comes from `useDelegates` (features/subagents), the one read of a root chat's delegates.

const MARK_ICON: Readonly<Record<Mark, typeof ClockIcon>> = {
  [Mark.Clock]: ClockIcon,
  [Mark.Spinner]: LoaderCircleIcon,
  [Mark.Shield]: ShieldAlertIcon,
  [Mark.Check]: CheckIcon,
  [Mark.Dot]: CircleDotIcon,
  [Mark.Cross]: XIcon,
  [Mark.Ban]: BanIcon,
};

// The states shown, for the window only (not stored): a module-level store so the choice survives the pane being remounted. Kept this simple so
// it can move to the shared app-state service (docs/specs/APP_STATE_PLAN.md) later.
let shownStates: ReadonlySet<DelegateState> = allStates();
const stateListeners = new Set<() => void>();
function setShownStates(next: ReadonlySet<DelegateState>): void {
  shownStates = next;
  stateListeners.forEach((listener) => listener());
}
/** Back to every state shown (the Clear action, and tests). */
export const resetAgentsFilter = (): void => setShownStates(allStates());
function useShownStates(): ReadonlySet<DelegateState> {
  return useSyncExternalStore(
    (listener) => {
      stateListeners.add(listener);
      return () => void stateListeners.delete(listener);
    },
    () => shownStates,
  );
}

function StateFilter({ shown, counts }: { shown: ReadonlySet<DelegateState>; counts: Readonly<Record<DelegateState, number>> }) {
  const hidden = hiddenCount(shown);
  return (
    <Popover>
      <PopoverTrigger render={<Button type="button" variant="ghost" size="icon-xs" className="relative" aria-label={hidden === 0 ? "Filter agents" : `Filter agents (${hidden})`} />}>
        <FilterIcon aria-hidden="true" />
        {hidden === 0 ? null : <span data-slot="filter-badge" aria-hidden="true" className="absolute -top-0.5 -right-0.5 size-2 rounded-full bg-primary" />}
      </PopoverTrigger>
      <PopoverContent align="end" className="w-56" aria-label="Filter agents by state">
        <ul className="flex flex-col gap-1.5">
          {FILTER_STATES.map((state) => (
            <li key={state} className="flex items-center gap-2 text-sm">
              <Checkbox id={`agents-filter-${state}`} checked={shown.has(state)} onCheckedChange={(on) => setShownStates(toggleState(shown, state, on))} />
              <label htmlFor={`agents-filter-${state}`} className="flex flex-1 items-center justify-between gap-2">
                {FILTER_LABELS[state]}
                <span className="text-xs text-muted-foreground">{counts[state]}</span>
              </label>
            </li>
          ))}
        </ul>
        <Button type="button" variant="outline" size="sm" disabled={hidden === 0} onClick={resetAgentsFilter}>
          Clear
        </Button>
      </PopoverContent>
    </Popover>
  );
}

/** The chat that started the listed agents, always the first entry of the pane so the person can go back to it from the same list. */
function RootRow({ id, title, open, onOpen }: { id: string; title: string; open: boolean; onOpen: (id: string) => void }) {
  return (
    <li data-slot="agent-root" data-session={id} data-open={open ? "true" : undefined}>
      <button type="button" aria-current={open ? "true" : undefined} onClick={() => onOpen(id)} className="flex w-full items-center gap-1.5 rounded-lg px-2 py-1.5 text-left outline-none hover:bg-sidebar-accent focus-visible:ring-3 focus-visible:ring-sidebar-ring/50 aria-[current=true]:bg-sidebar-accent">
        <MessageSquareIcon className="size-3.5 shrink-0" aria-hidden="true" />
        <span className="min-w-0 truncate text-sm font-medium">{title}</span>
        <span className="ml-auto shrink-0 text-xs text-muted-foreground">Main</span>
      </button>
    </li>
  );
}

function AgentRow({ row, open, onOpen }: { row: AgentRowView; open: boolean; onOpen: (row: AgentRowView) => void }) {
  const Icon = MARK_ICON[row.mark];
  return (
    <li data-slot="agent-row" data-state={row.view.state} data-session={row.id} data-open={open ? "true" : undefined} aria-current={open ? "true" : undefined}>
      <button type="button" onClick={() => onOpen(row)} className="flex w-full flex-col gap-0.5 rounded-lg px-2 py-1.5 text-left outline-none hover:bg-sidebar-accent focus-visible:ring-3 focus-visible:ring-sidebar-ring/50">
        <span className="flex items-center gap-1.5">
          <Icon className={row.mark === Mark.Spinner ? "size-3.5 shrink-0 animate-spin" : "size-3.5 shrink-0"} aria-hidden="true" />
          <span className="min-w-0 truncate text-sm font-medium">{row.name}</span>
          <span className="ml-auto shrink-0 text-xs text-muted-foreground">{row.label}</span>
        </span>
        <span className="truncate text-xs text-muted-foreground">{row.task}</span>
      </button>
      {row.issue === null ? null : (
        <Link to={`/issues/${row.issue}`} aria-label={`Issue ${row.issue} of ${row.name}`} className="ml-7 text-xs text-muted-foreground underline">
          #{row.issue}
        </Link>
      )}
    </li>
  );
}

export function AgentsList({ sessionId, projectId }: { sessionId: string | null; projectId: string | null }) {
  const client = useClient();
  const queries = useQueryClient();
  const [all, setAll] = useState(false);
  // The project scope needs a project: without one the switch is off.
  const wide = all && projectId !== null;
  // With a sub-agent open (however deep) the pane lists the root chat's agents, the open one among them.
  const ofRoot = useDelegatesOfRoot(wide ? null : sessionId);
  const ofProject = useDelegates(wide ? { projectId } : null);
  const query = wide ? ofProject : ofRoot.query;
  const listed = ofRoot.rootId;
  const idle = !wide && sessionId === null;
  // The root chat: its own row heads the list (not filtered), and its Chat tab is the open one unless an agent's tab is shown over it.
  const root = useQuery({ queryKey: keys.sessions.get(listed ?? ""), queryFn: () => client.sessions.get({ sessionId: listed as string }), enabled: !wide && listed !== null, retry: false });
  const tabs = useChatTabs(listed ?? "", "");
  const rootOpen = sessionId === listed && tabs.active === CHAT_TAB_ID;
  const rows = useMemo(() => sortAgents(query.data ?? []).map(rowView), [query.data]);
  const shown = useShownStates();
  const counts = useMemo(() => countStates(rows), [rows]);
  const visible = useMemo(() => filterAgents(rows, shown), [rows, shown]);
  const showRoot = !wide && listed !== null && root.isSuccess && query.isSuccess;

  const openRoot = (id: string): void => {
    showChatTab(id);
    navigate(pathFor(SESSION_ROUTE, { id }));
  };
  const open = (row: AgentRowView): void => {
    // The agent's session opens as a tab of the chat that started it (the chat itself when it is not known), and that chat is shown.
    const root = listed ?? row.parentId;
    if (root === null) {
      navigate(pathFor(SESSION_ROUTE, { id: row.id }));
    } else {
      navigate(pathFor(SESSION_ROUTE, { id: openAgentSession(root, row.id, row.name) }));
    }
    // The chat screen marks it seen on open too; this makes the state change at once.
    client.sessions
      .markSeen({ sessionId: row.id })
      .then(() => queries.invalidateQueries({ queryKey: keys.agents.all }))
      .catch((error: unknown) => console.warn(`sessions.mark_seen failed for ${row.id}`, error));
  };

  return (
    <section aria-label="Agents" className="flex min-h-0 flex-col">
      <div className="flex items-center justify-between gap-2 px-2 py-1">
        <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Agents</h2>
        <div className="flex items-center gap-1.5">
          <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
            All in project
            <Switch size="sm" checked={wide} disabled={projectId === null} onCheckedChange={setAll} aria-label="All in project" />
          </label>
          <StateFilter shown={shown} counts={counts} />
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {idle ? <p className="px-4 py-2 text-xs text-muted-foreground">Pick a project to see its agents</p> : null}
        {!idle && query.isPending ? <Skeleton className="mx-2 h-10" role="status" aria-label="Loading agents" /> : null}
        {query.isError ? (
          <p role="alert" className="px-4 py-2 text-xs text-destructive">
            {messageOf(query.error)}
          </p>
        ) : null}
        {query.isSuccess && rows.length === 0 ? <p className="px-4 py-2 text-xs text-muted-foreground">No agents yet</p> : null}
        {query.isSuccess && rows.length > 0 && visible.length === 0 ? (
          <p className="px-4 py-2 text-xs text-muted-foreground">
            No agents match the filter{" "}
            <button type="button" onClick={resetAgentsFilter} className="underline">
              Clear
            </button>
          </p>
        ) : null}
        {visible.length === 0 && !showRoot ? null : (
          <ul aria-label="Agents list" className="flex flex-col gap-0.5">
            {showRoot ? <RootRow id={listed} title={root.data?.session.title ?? "Untitled session"} open={rootOpen} onOpen={openRoot} /> : null}
            {visible.map((row) => (
              <AgentRow key={row.id} row={row} open={row.id === sessionId || tabs.active === sessionTabId(row.id)} onOpen={open} />
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
