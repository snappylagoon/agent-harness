import { ListTodoIcon, MessageCircleIcon, PlusIcon, XIcon } from "lucide-react";
import { useState } from "react";
import type { ReactNode } from "react";

import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Button } from "@/components/ui/button";
import { cn } from "cn";
import { ISSUE_STATE } from "../../features/board/Board";
import { TasksPane, ownIssues, useTasksScope } from "../../features/board/TasksPane";
import { useIssues } from "../../features/board/useBoard";
import { rowView, sortAgents } from "../../features/sidebar/Agents";
import { useDelegates } from "../../features/subagents/useDelegates";
import { CHAT_TAB_ID, TabKind } from "../../features/tabs/Tabs";
import type { Tab } from "../../features/tabs/Tabs";
import { useChatTabs } from "../../features/tabs/useChatTabs";
import { useIsOrchestrator } from "../../features/tabs/useIsOrchestrator";
import { ChatView } from "./ChatScreen";
import { MainSurface } from "../../layout/MainSurface";

// The content of a chat as file-style tabs (several things in view at once, per chat): an orchestrator's chat has first its Tasks, then the orchestrator's chat, then whatever
// a person opened with "+" or from the sidebar hierarchy (an agent's session today). A regular chat (any other agent, or none) has no strip: the dock draws its panes. The chat tab stays mounted while another is shown, so a draft and
// the scroll place survive; the others are drawn when they are shown. The opened tabs are kept in the window's memory (`useChatTabs`).

/** The first tab: every chat is the orchestrator's (the session's own title is in the header of the chat). */
const ORCHESTRATOR_LABEL = "Orchestrator";

const TAB_ICON = { [TabKind.Chat]: MessageCircleIcon, [TabKind.Tasks]: ListTodoIcon, [TabKind.Session]: MessageCircleIcon } as const;

/** An agent's session shown as a tab: its chat, with a switch to its Tasks (its own issue, see `TasksPane`). The chat stays mounted while Tasks is shown. */
function AgentTab({ sessionId, workspaceId, onShowChat }: { sessionId: string; workspaceId: string; onShowChat: () => void }) {
  const [tasks, setTasks] = useState(false);
  return (
    <>
      <div role="group" aria-label="Agent view" className="flex h-(--chrome-height) shrink-0 items-center gap-1 px-2">
        <Button type="button" size="xs" className="h-(--chrome-control-height)" variant={tasks ? "outline" : "secondary"} aria-pressed={!tasks} onClick={() => setTasks(false)}>Chat</Button>
        <Button type="button" size="xs" className="h-(--chrome-control-height)" variant={tasks ? "secondary" : "outline"} aria-pressed={tasks} onClick={() => setTasks(true)}>Tasks</Button>
      </div>
      <div className={tasks ? "hidden" : "flex min-h-0 min-w-0 flex-1 flex-col"}>
        <ChatView sessionId={sessionId} embedded workspaceId={workspaceId} onShowChat={onShowChat} />
      </div>
      {tasks ? <TasksPane sessionId={sessionId} /> : null}
    </>
  );
}

/** The agents this chat started that are not open yet, to open as tabs. */
function AddTab({ rootId, opened, onOpen }: { rootId: string; opened: readonly Tab[]; onOpen: (sessionId: string, label: string) => void }) {
  const delegates = useDelegates({ sessionId: rootId });
  const taken = new Set(opened.map((tab) => tab.sessionId));
  const rows = sortAgents(delegates.data ?? []).map(rowView).filter((row) => !taken.has(row.id));
  return (
    <DropdownMenu>
      <DropdownMenuTrigger aria-label="Open a tab" className="ml-1 inline-flex size-(--chrome-control-height) shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50">
        <PlusIcon className="size-4" aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-56">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Agents of this chat</DropdownMenuLabel>
          {rows.length === 0 ? <p className="px-2 py-1.5 text-xs text-muted-foreground">No agents to open yet</p> : null}
          {rows.map((row) => (
            <DropdownMenuItem key={row.id} onClick={() => onOpen(row.id, row.name)}>
              <span className="min-w-0 flex-1 truncate">{row.name}</span>
              <span className="text-xs text-muted-foreground">{row.label}</span>
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const tabClass = (selected: boolean): string =>
  cn("flex h-(--chrome-control-height) max-w-56 shrink-0 items-center gap-1.5 rounded-t-md border border-b-0 px-2.5 text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50", selected ? "bg-background font-medium" : "border-transparent text-muted-foreground hover:bg-accent/50");

function CloseMark({ onClose }: { onClose: () => void }) {
  return (
    <span
      data-slot="tab-close"
      aria-hidden="true"
      onClick={(event) => {
        event.stopPropagation();
        onClose();
      }}
      className="inline-flex size-(--chrome-control-height) shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
    >
      <XIcon className="size-3" />
    </span>
  );
}

export function ChatWorkspace({ sessionId }: { sessionId: string }) {
  return <Workspace sessionId={sessionId} orchestrator={useIsOrchestrator(sessionId)} />;
}

/** One tree for every mode, so `ChatView` is not remounted when the mode is known: `orchestrator` true draws the full strip, anything else an empty one. */
function Workspace({ sessionId, orchestrator }: { sessionId: string; orchestrator: boolean | null }) {
  const strip = useChatTabs(sessionId, ORCHESTRATOR_LABEL);
  const scope = useTasksScope(sessionId);
  const issues = useIssues({ kind: "session", sessionId: scope.rootId ?? sessionId });
  const open = ownIssues(scope.ownNumber)(issues.data ?? []).filter((issue) => issue.state !== ISSUE_STATE.Closed).length;
  const label = (tab: Tab): ReactNode => (tab.kind === TabKind.Tasks && open > 0 ? `${tab.label} (${open})` : tab.label);
  const shown = strip.tabs.find((tab) => tab.id === (orchestrator === true ? strip.active : CHAT_TAB_ID))!;
  return (
    <section aria-label="Chat workspace" aria-busy={orchestrator === null ? "true" : undefined} className="flex min-w-0 flex-1 flex-col overflow-hidden">
      <div data-chat-workspace-tabs className="flex h-(--chrome-height) shrink-0 items-center border-b bg-muted/30 px-2">
        {orchestrator === true ? <div role="tablist" aria-label="Chat tabs" className="flex min-w-0 items-center gap-0.5 overflow-x-auto [scrollbar-width:none]">
          {strip.tabs.map((tab) => {
            const Icon = TAB_ICON[tab.kind];
            const selected = tab.id === strip.active;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                id={`tab-${tab.id}`}
                aria-selected={selected}
                aria-controls={`panel-${tab.id}`}
                tabIndex={selected ? 0 : -1}
                title={tab.closable ? "Delete or middle-click closes this tab" : undefined}
                onClick={() => strip.select(tab.id)}
                onAuxClick={(event) => (tab.closable && event.button === 1 ? strip.close(tab.id) : undefined)}
                onKeyDown={(event) => (tab.closable && event.key === "Delete" ? strip.close(tab.id) : undefined)}
                className={tabClass(selected)}
              >
                <Icon className="size-3.5 shrink-0" aria-hidden="true" />
                <span className="truncate">{label(tab)}</span>
                {tab.closable ? (
                  <span
                    data-slot="tab-close"
                    aria-hidden="true"
                    onClick={(event) => {
                      event.stopPropagation();
                      strip.close(tab.id);
                    }}
                    className="inline-flex size-(--chrome-control-height) shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
                  >
                    <XIcon className="size-3" />
                  </span>
                ) : null}
              </button>
            );
          })}
        </div> : null}
        {orchestrator === true ? <AddTab rootId={sessionId} opened={strip.tabs} onOpen={strip.open} /> : null}
      </div>
      <MainSurface role={orchestrator === true ? "tabpanel" : undefined} id={`panel-${CHAT_TAB_ID}`} aria-labelledby={orchestrator === true ? `tab-${CHAT_TAB_ID}` : undefined} hidden={shown.kind !== TabKind.Chat} className={shown.kind === TabKind.Chat ? "headed-surface" : "hidden"}>
        <ChatView sessionId={sessionId} shortcut={shown.kind === TabKind.Chat} />
      </MainSurface>
      {shown.kind === TabKind.Chat ? null : (
        <MainSurface role="tabpanel" id={`panel-${shown.id}`} aria-labelledby={`tab-${shown.id}`} className="headed-surface">
          {shown.kind === TabKind.Tasks ? <TasksPane sessionId={sessionId} /> : <AgentTab key={shown.sessionId} sessionId={shown.sessionId} workspaceId={sessionId} onShowChat={() => strip.select(CHAT_TAB_ID)} />}
        </MainSurface>
      )}
    </section>
  );
}
