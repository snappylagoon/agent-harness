import { FadeText } from "@/components/ui/fade-text";
import { useQuery } from "@tanstack/react-query";
import { ChevronsUpDownIcon } from "lucide-react";
import { useMemo, useState } from "react";

import { DelegateState as SubagentState } from "@agent-harness/client-sdk";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandSeparator } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { SessionActivityStatus } from "../activity/Spinners";
import { useSessionActivity, useSessionActivityOf } from "../activity/useActivity";
import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { navigate } from "../../router/Router";
import { SESSIONS_ALL_ROUTE, SESSIONS_ROUTE } from "../../screens/sessions/paths";
import { useWaiting } from "../approvals/Approvals";
import { sessionSearchText } from "../palette/Palette";
import { useFlag } from "../settings/Flags";
import { useAttentionTiers } from "../sidebar/AttentionTiers";
import { useSidebarProject } from "../sidebar/CurrentProject";
import { RowIndicator, groupSessions, rowIndicatorOf, sessionTitle } from "../sidebar/Grouping";
import type { SessionRow } from "../sidebar/Grouping";
import { useRowActionRunner } from "../sidebar/RowActions";
import { RowContextMenu } from "../sidebar/RowContextMenu";
import { rowActions, rowKind } from "../sidebar/RowMenu";
import { useSessionPins } from "../sidebar/SessionPins";
import { useSessionPinDrag } from "../sidebar/SessionPinDrag";
import { useScopedSessions } from "../sidebar/ScopedSessions";
import { SessionRowDetails, SessionRowTitle } from "../sidebar/SessionRow";
import { useStatusLabels } from "../sidebar/StatusLabels";
import { StateBadge } from "../subagents/StateBadge";
import { stateOf } from "../subagents/States";
import type { AgentView, SubAgent } from "../subagents/States";
import { useChildSubagents } from "../subagents/useChildSubagents";
import { useSessionCheckouts } from "../workspaces/ProjectCheckouts";
import { openSubAgentOnDock } from "../layout/useDockKeys";
import { openSession } from "./BackButton";
import { pickerGroups } from "./PickerGroups";
import { useSessionMenu } from "./SessionMenu";

function PickerRows({ currentId, projectId, parent, children, rootId, sessions, close, handlers }: {
  currentId: string;
  projectId: string | null;
  parent: SessionRow | null;
  children: readonly SubAgent[];
  rootId: string;
  sessions: readonly SessionRow[];
  close: () => void;
  handlers: ReturnType<typeof useSessionMenu>["handlers"];
}) {
  const checkoutOf = useSessionCheckouts(projectId);
  const dock = useFlag("dockEnabled");
  const tiers = useAttentionTiers(projectId).data;
  const showLabels = useStatusLabels();
  const { pinned, setPinned, movePin, isPinned } = useSessionPins(projectId);
  const waiting = useWaiting().data;
  const needsApproval = useMemo(() => new Set((waiting ?? []).map((item) => item.sessionId)), [waiting]);
  const groups = useMemo(() => groupSessions(sessions.filter((row) => row.id !== parent?.id), needsApproval, "", { pinned }), [sessions, parent, needsApproval, pinned]);
  const pinnedIds = useMemo(() => groups.pinned.map((row) => row.id), [groups.pinned]);
  const pinDrag = useSessionPinDrag({
    ids: pinnedIds,
    titleOf: (id) => { const row = sessions.find((one) => one.id === id); return row === undefined ? "Untitled session" : sessionTitle(row); },
    onMove: movePin,
  });
  const activity = useSessionActivity();
  const run = useRowActionRunner();
  const go = (action: () => void) => {
    close();
    action();
  };
  const item = (row: SessionRow, options: { parent?: true; child?: AgentView; dragPin?: true } = {}) => {
    const current = row.id === currentId;
    const title = options.parent ? `Parent: ${sessionTitle(row)}` : sessionTitle(row);
    const tier = tiers?.get(row.id);
    const approval = needsApproval.has(row.id);
    const indicator = rowIndicatorOf(activity.get(row.id), approval ? undefined : tier?.tier, current);
    const pin = options.child ? undefined : isPinned(row.id);
    const actions = rowActions(rowKind({ subAgent: options.child !== undefined, inProject: projectId !== null }), {
      dock, pinned: pin,
      running: options.child?.state === SubagentState.Working || options.child?.state === SubagentState.Blocked,
      unseen: options.child?.state === SubagentState.Done,
    });
    const inRootDock = options.parent === true || options.child !== undefined || row.id === rootId;
    const dragPin = options.dragPin === true ? pinDrag.rowProps(row.id) : {};
    return (
      <RowContextMenu key={row.id} label={`Actions for ${sessionTitle(row)}`} actions={actions}
        run={(action) => go(() => run(action, { id: row.id, setPinned, rootId: inRootDock ? rootId : null, dialogs: handlers(row) }))}
        render={<CommandItem aria-label={title} value={`${options.parent ? "Parent " : ""}${sessionSearchText(row)}`}
          className={options.dragPin ? "cursor-grab active:cursor-grabbing" : undefined}
          data-checked={current} data-session-pin-id={options.dragPin === true ? row.id : undefined} {...dragPin}
          onSelect={() => go(() => (inRootDock ? openSubAgentOnDock(row.id) : openSession(row.id)))} />}>
        <div className="group/session-row min-w-0 flex-1 data-dragging:opacity-50" data-dragging={pinDrag.draggingId === row.id || undefined}>
          <SessionRowTitle row={row} pinned={pin} title={title} approval={approval} indicator={indicator}
            badge={options.child === undefined ? undefined : <StateBadge view={options.child} activity={activity.get(row.id)} />} />
          <SessionRowDetails row={row} approval={approval} indicator={options.child === undefined || indicator === RowIndicator.DoneUnseen ? indicator : RowIndicator.None} tier={showLabels ? tier : undefined} checkout={checkoutOf(row.id)} />
        </div>
      </RowContextMenu>
    );
  };

  return (
    <>
    <CommandList>
      <CommandEmpty>No session matches.</CommandEmpty>
      {parent === null ? null : <CommandGroup>{item(parent, { parent: true })}</CommandGroup>}
      {children.length === 0 ? null : <CommandGroup heading="Subagents">{children.map((child) => item(child, { child: stateOf(child) }))}</CommandGroup>}
      {groups.attention.length > 0 && <CommandGroup heading="Needs approval">{groups.attention.map((row) => item(row))}</CommandGroup>}
      {groups.pinned.length > 0 && <CommandGroup heading="Pinned" data-session-pin-list="">{groups.pinned.map((row) => item(row, pinnedIds.length > 1 ? { dragPin: true } : {}))}</CommandGroup>}
      {groups.rest.length > 0 && <CommandGroup heading="Sessions">{groups.rest.map((row) => item(row))}</CommandGroup>}
      <CommandSeparator alwaysRender />
      <CommandGroup forceMount>
        <CommandItem value="All sessions" forceMount onSelect={() => go(() => navigate(SESSIONS_ALL_ROUTE))}>
          All sessions
        </CommandItem>
      </CommandGroup>
    </CommandList>
    {pinDrag.overlay}
    </>
  );
}

export function SessionPicker({ currentId, title }: { currentId: string; title: string }) {
  const [open, setOpen] = useState(false);
  const activity = useSessionActivityOf(currentId);
  const projectId = useSidebarProject();
  const sessions = useScopedSessions(projectId);
  const client = useClient();
  const own = useQuery({ queryKey: keys.sessions.get(currentId), queryFn: () => client.sessions.get({ sessionId: currentId }), retry: false });
  const parentId = own.data?.session.parentSessionId ?? null;
  const parentSession = useQuery({ queryKey: keys.sessions.get(parentId ?? ""), queryFn: () => client.sessions.get({ sessionId: parentId as string }), enabled: parentId !== null, retry: false });
  const rootId = parentId ?? currentId;
  const subAgents = useChildSubagents(rootId);
  const { parent, subAgents: children } = pickerGroups({
    currentId,
    parent: parentId !== null ? parentSession.data?.session ?? null : null,
    children: subAgents.children,
  });
  const { handlers, dialogs } = useSessionMenu({ onDeleted: (id) => (id === currentId ? navigate(SESSIONS_ROUTE) : undefined) });
  return (
    <>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger render={<button type="button" aria-label="Choose a session" className="flex h-(--chrome-control-height) min-w-16 max-w-[min(20rem,50cqw)] items-center whitespace-nowrap gap-1.5 rounded-lg px-2 text-base font-medium outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50" />}>
          <FadeText className="min-w-0">{title}</FadeText>
          <ChevronsUpDownIcon className="size-4 shrink-0 text-muted-foreground" />
        </PopoverTrigger>
        <SessionActivityStatus activity={activity} />
        <PopoverContent align="start" className="w-80 max-w-[calc(100vw-2rem)] p-0">
          <Command>
            <CommandInput placeholder="Search sessions" aria-label="Search sessions" />
            <PickerRows currentId={currentId} projectId={projectId} parent={parent} children={children}
              rootId={rootId} sessions={sessions.data ?? []} close={() => setOpen(false)} handlers={handlers} />
          </Command>
        </PopoverContent>
      </Popover>
      {dialogs}
    </>
  );
}
