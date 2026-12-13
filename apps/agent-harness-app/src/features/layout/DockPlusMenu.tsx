import { FileDiffIcon, GlobeIcon, LayoutGridIcon, ListTodoIcon, MessageCirclePlusIcon, PlugIcon, PlusIcon, SquareTerminalIcon, UsersIcon } from "lucide-react";
import type { IDockviewHeaderActionsProps } from "dockview-react";

import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useClient } from "../../client/ClientProvider";
import { notifyError } from "../../lib/Toast";
import { useCreateSession } from "../../screens/sessions/useCreateSession";
import { usePaneEntries } from "../../slots/Entries";
import { disabledReason } from "../chat/AgentPicker";
import { useAgentList } from "../pickers/Hooks";
import { openTerminal } from "../terminal/OpenTerminal";
import { useTerminalsAvailable } from "../terminal/Available";
import { DockCommand, LayoutCommand, MAX_CHAT_PANES } from "./Constants";
import { chatPanesFull, openNewChatPane, openPluginPane, sessionOfFocusedPane, showTasksPane } from "./Layout";
import type { LayoutScope } from "./Layout";
import { layoutLabel, layoutUnavailable } from "./LayoutCommands";
import { updateLayout, useLayout } from "./LayoutStore";
import { runDockCommand } from "./useDockKeys";

// The "+" of a dock group's header: opens a new chat, an agent's session, a terminal, a browser, the Tasks of the focused chat, or a plugin pane. It acts on the
// group it is in (that group is focused first). A chat or an agent session is a chat pane, so at the cap (`MAX_CHAT_PANES`) those rows are disabled and the reason is
// shown in the menu. It is a shadcn Dropdown Menu: the keyboard opens it (Enter or Space), arrows move, Right opens the agents, Esc closes.

export const PLUS_MENU_TEXT = {
  trigger: "Open a pane",
  newChat: "New chat",
  agent: "Agent session",
  terminal: "Terminal",
  browser: "Browser",
  changes: "Changes",
  tasks: "Tasks",
  layout: "Layout",
  plugins: "Plugin panes",
  full: `At most ${MAX_CHAT_PANES} chat panes are open: close one to open another`,
  noChat: "Focus a chat to open its Tasks",
} as const;

/** The entries of the "Layout" submenu, in order: the five presets, equalise, rotate and flip. */
export const LAYOUT_MENU_COMMANDS: readonly LayoutCommand[] = [
  LayoutCommand.PresetEvenHorizontal,
  LayoutCommand.PresetEvenVertical,
  LayoutCommand.PresetMainVertical,
  LayoutCommand.PresetMainHorizontal,
  LayoutCommand.PresetTiled,
  LayoutCommand.Equalize,
  LayoutCommand.Rotate,
  LayoutCommand.FlipSplit,
];

/** The label of a layout command inside the submenu: the table's label without its "Layout: " or "Pane: " prefix. */
const menuLabel = (id: LayoutCommand): string => layoutLabel(id).replace(/^(?:Layout|Pane): /, "");

export function DockPlusMenu({ scope, group }: { scope: LayoutScope; group: IDockviewHeaderActionsProps["group"] }) {
  const client = useClient();
  const create = useCreateSession();
  const { doc } = useLayout(scope);
  const terminals = useTerminalsAvailable();
  const agents = useAgentList();
  const plugins = usePaneEntries().filter((entry) => entry.replaces === undefined);
  const full = chatPanesFull(doc);
  const tasksOf = sessionOfFocusedPane(doc);

  const onGroup = (): void => group.activePanel?.api.setActive();
  const openChat = async (agent: string | null): Promise<void> => {
    try {
      const created = await create(agent === null ? {} : { catalogAgent: agent });
      updateLayout(scope, (current) => openNewChatPane(current, created.session.id));
    } catch (error) {
      notifyError(error);
    }
  };

  return (
    <DropdownMenu onOpenChange={(open) => (open ? onGroup() : undefined)}>
      <DropdownMenuTrigger render={<Button type="button" variant="ghost" size="icon-xs" className="size-(--chrome-control-height)" aria-label={PLUS_MENU_TEXT.trigger} data-dock-plus="true" />}>
        <PlusIcon aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60">
        {full ? (
          <DropdownMenuGroup>
            <DropdownMenuLabel className="whitespace-normal font-normal">{PLUS_MENU_TEXT.full}</DropdownMenuLabel>
          </DropdownMenuGroup>
        ) : null}
        <DropdownMenuItem disabled={full} onClick={() => void openChat(null)}>
          <MessageCirclePlusIcon />
          {PLUS_MENU_TEXT.newChat}
        </DropdownMenuItem>
        <DropdownMenuSub>
          <DropdownMenuSubTrigger disabled={full}>
            <UsersIcon />
            {PLUS_MENU_TEXT.agent}
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="w-64" aria-label={PLUS_MENU_TEXT.agent}>
            {(agents.data ?? []).map((agent) => {
              const reason = disabledReason(agent);
              return (
                <DropdownMenuItem key={agent.id} disabled={reason !== null} title={reason ?? undefined} onClick={() => void openChat(agent.id)}>
                  {agent.name}
                </DropdownMenuItem>
              );
            })}
            {(agents.data ?? []).length === 0 ? (
              <DropdownMenuGroup>
                <DropdownMenuLabel className="font-normal">No agents</DropdownMenuLabel>
              </DropdownMenuGroup>
            ) : null}
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        <DropdownMenuSeparator />
        {terminals ? (
          <DropdownMenuItem onClick={() => void openTerminal(client, { here: false }).then((message) => (message === null ? undefined : notifyError(message)))}>
            <SquareTerminalIcon />
            {PLUS_MENU_TEXT.terminal}
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem onClick={() => runDockCommand(DockCommand.OpenBrowser)}>
          <GlobeIcon />
          {PLUS_MENU_TEXT.browser}
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => runDockCommand(DockCommand.OpenChanges)}>
          <FileDiffIcon />
          {PLUS_MENU_TEXT.changes}
        </DropdownMenuItem>
        <DropdownMenuItem disabled={tasksOf === null} title={tasksOf === null ? PLUS_MENU_TEXT.noChat : undefined} onClick={() => (tasksOf === null ? undefined : updateLayout(scope, (current) => showTasksPane(current, tasksOf)))}>
          <ListTodoIcon />
          {PLUS_MENU_TEXT.tasks}
        </DropdownMenuItem>
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            <LayoutGridIcon />
            {PLUS_MENU_TEXT.layout}
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="w-64" aria-label={PLUS_MENU_TEXT.layout}>
            {LAYOUT_MENU_COMMANDS.map((id) => {
              const reason = layoutUnavailable(id, doc);
              return (
                <DropdownMenuItem key={id} disabled={reason !== null} title={reason ?? undefined} onClick={() => runDockCommand(id)}>
                  {menuLabel(id)}
                </DropdownMenuItem>
              );
            })}
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        {plugins.length === 0 ? null : (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuLabel>{PLUS_MENU_TEXT.plugins}</DropdownMenuLabel>
              {plugins.map((entry) => (
                <DropdownMenuItem key={entry.id} onClick={() => updateLayout(scope, (current) => openPluginPane(current, entry.id, entry.label ?? entry.id))}>
                  <PlugIcon />
                  {entry.label ?? entry.id}
                </DropdownMenuItem>
              ))}
            </DropdownMenuGroup>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

