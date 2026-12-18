import { useQuery } from "@tanstack/react-query";
import { ChevronsUpDownIcon } from "lucide-react";
import { useState } from "react";

import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandSeparator } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { StateBadge } from "../subagents/StateBadge";
import { stateOf } from "../subagents/States";
import { useSubAgents } from "../subagents/useSubAgents";
import { pickerGroups } from "./PickerGroups";
import { sessionSearchText } from "../palette/Palette";
import { navigate, pathFor } from "../../router/Router";
import { SESSIONS_ALL_ROUTE, SESSION_ROUTE } from "../../screens/sessions/paths";
import { openSession } from "./BackButton";
import { useSidebarProject } from "../sidebar/CurrentProject";
import { useScopedSessions } from "../sidebar/ScopedSessions";

// The session selector of the chat header: the current session's title as a button, a popover with a search box and the sessions (the
// current one marked), and the way to the full list. It lists what the sidebar lists (the selected project's chats in Projects, the chats with no project in Chats); the open session is the title either way.

export function SessionPicker({ currentId, title }: { currentId: string; title: string }) {
  const [open, setOpen] = useState(false);
  const sessions = useScopedSessions(useSidebarProject());
  const client = useClient();
  const own = useQuery({ queryKey: keys.sessions.get(currentId), queryFn: () => client.sessions.get({ sessionId: currentId }), retry: false });
  const parentId = own.data?.session.parentSessionId ?? null;
  const parentSession = useQuery({ queryKey: keys.sessions.get(parentId ?? ""), queryFn: () => client.sessions.get({ sessionId: parentId as string }), enabled: parentId !== null, retry: false });
  // A sub-agent lists its siblings; a root chat its own children.
  const subAgents = useSubAgents(parentId ?? currentId);
  const { parent, subAgents: children } = pickerGroups({
    currentId,
    parent: parentId !== null && parentSession.isSuccess ? { id: parentId, title: parentSession.data.session.title ?? null } : null,
    children: subAgents.children,
  });
  const go = (action: () => void): void => {
    setOpen(false);
    action();
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger render={<button type="button" aria-label="Choose a session" className="flex h-(--chrome-control-height) min-w-16 max-w-[min(20rem,50cqw)] items-center whitespace-nowrap gap-1.5 rounded-lg px-2 text-base font-medium outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50" />}>
        <span className="min-w-0 truncate whitespace-nowrap">{title}</span>
        <ChevronsUpDownIcon className="size-4 shrink-0 text-muted-foreground" />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 p-0">
        <Command>
          <CommandInput placeholder="Search sessions" aria-label="Search sessions" />
          <CommandList>
            <CommandEmpty>No session matches.</CommandEmpty>
            {parent !== null && (
              <CommandGroup>
                <CommandItem value={`Parent ${sessionSearchText(parent)}`} onSelect={() => go(() => openSession(parent.id))}>
                  <span className="truncate">Parent: {parent.title ?? "Untitled session"}</span>
                </CommandItem>
              </CommandGroup>
            )}
            {children.length > 0 && (
              <CommandGroup heading="Sub-agents">
                {children.map((child) => (
                  <CommandItem key={child.id} value={sessionSearchText(child)} data-checked={child.id === currentId} onSelect={() => go(() => navigate(pathFor(SESSION_ROUTE, { id: child.id })))}>
                    <span className="truncate">{child.title ?? "Untitled session"}</span>
                    <StateBadge view={stateOf(child)} />
                  </CommandItem>
                ))}
              </CommandGroup>
            )}
            <CommandGroup heading="Sessions">
              {(sessions.data ?? []).map((session) => (
                <CommandItem key={session.id} value={sessionSearchText(session)} data-checked={session.id === currentId} onSelect={() => go(() => openSession(session.id))}>
                  <span className="truncate">{session.title ?? "Untitled session"}</span>
                </CommandItem>
              ))}
            </CommandGroup>
            <CommandSeparator alwaysRender />
            <CommandGroup forceMount>
              <CommandItem value="All sessions" forceMount onSelect={() => go(() => navigate(SESSIONS_ALL_ROUTE))}>
                All sessions
              </CommandItem>
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
