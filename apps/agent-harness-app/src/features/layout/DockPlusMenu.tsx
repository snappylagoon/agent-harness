import type { IDockviewHeaderActionsProps } from "dockview-react";
import { useReducer } from "react";
import { FileDiffIcon, GlobeIcon, LayoutGridIcon, MessageCirclePlusIcon, PlugIcon, PlusIcon, SquareTerminalIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { reduceSplitAction, SPLIT_ACTION_IDLE, SplitActionEvent, SplitActionPhase } from "@/components/ui/lib/split-action";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useClient } from "../../client/ClientProvider";
import { notifyError } from "../../lib/Toast";
import { AgentSessionMenuItems, useOpenSession } from "../../screens/sessions/AgentSessionMenu";
import { usePaneEntries } from "../../slots/Entries";
import { useTerminalsAvailable } from "../terminal/Available";
import { openTerminal } from "../terminal/OpenTerminal";
import { DockCommand, LayoutCommand } from "./Constants";
import type { LayoutScope } from "./Layout";
import { openPluginPane } from "./Layout";
import { layoutLabel, layoutUnavailable } from "./LayoutCommands";
import { updateLayout, useLayout } from "./LayoutStore";
import { StripMode, useStripMode } from "./TabStripFit";
import { runDockCommand } from "./useDockKeys";

// The group menu creates chats through resolved navigation; layout commands remain local.

export const PLUS_MENU_TEXT = {
  trigger: "Open a pane",
  newChat: "New chat",
  terminal: "Terminal",
  browser: "Browser",
  changes: "Changes",
  layout: "Layout",
  plugins: "Plugin panes",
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

function PlusMenu({ scope, group, align }: { scope: LayoutScope; group: IDockviewHeaderActionsProps["group"]; align: "start" | "end" }) {
  const client = useClient();
  const openChat = useOpenSession();
  const { doc } = useLayout(scope);
  const terminals = useTerminalsAvailable();
  const plugins = usePaneEntries().filter((entry) => entry.replaces === undefined);
  const [split, dispatchSplit] = useReducer(reduceSplitAction, SPLIT_ACTION_IDLE);

  const onGroup = (): void => group.activePanel?.api.setActive();
  return (
    <DropdownMenu onOpenChange={(open) => { if (open) onGroup(); else dispatchSplit({ type: SplitActionEvent.Closed }); }}>
      <DropdownMenuTrigger render={<Button type="button" variant="ghost" size="icon-xs" className="size-(--chrome-control-height)" aria-label={PLUS_MENU_TEXT.trigger} data-dock-plus="true" />}>
        <PlusIcon aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align={align} className="w-60">
        <div data-split-state={split.phase} className="flex items-stretch rounded-md hover:bg-accent/50 has-focus-visible:bg-accent/50 data-[split-state=open]:bg-accent/50">
          <DropdownMenuItem className="min-w-0 flex-1 rounded-r-none focus:not-hover:not-focus-visible:bg-transparent hover:bg-accent" onClick={() => void openChat(null)}>
            <MessageCirclePlusIcon />
            {PLUS_MENU_TEXT.newChat}
          </DropdownMenuItem>
          <DropdownMenuSub open={split.phase === SplitActionPhase.MenuOpen} onOpenChange={(open) => dispatchSplit({ type: open ? SplitActionEvent.Opened : SplitActionEvent.Closed })}>
            <DropdownMenuSubTrigger aria-label="Choose agent for new chat" className="justify-center rounded-l-none px-2 focus:not-hover:not-focus-visible:not-data-popup-open:bg-transparent hover:bg-accent" />
            <DropdownMenuSubContent className="w-64" aria-label="Choose agent for new chat">
              <AgentSessionMenuItems onChoose={(agent) => void openChat(agent)} />
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        </div>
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


/** The two places a group's "+" can be drawn: right after the last tab (the library's left actions), or at the strip's far right (its right actions, beside the overflow count). */
export const DockPlusSlot = { AfterTabs: "after_tabs", End: "end" } as const;
export type DockPlusSlot = (typeof DockPlusSlot)[keyof typeof DockPlusSlot];

/** The "+" of a group, drawn in `slot` only while the strip's mode says it belongs there (`TabStripFit.ts`: after the tabs while they fit, at the end once they overflow). Both slots render this; one shows the button. */
export function DockPlusMenu({ scope, group, slot }: { scope: LayoutScope; group: IDockviewHeaderActionsProps["group"]; slot: DockPlusSlot }) {
  const { ref, mode } = useStripMode();
  const here = slot === DockPlusSlot.End ? mode === StripMode.Overflow : mode === StripMode.Fit;
  return (
    <span ref={ref} className="contents">
      {here ? <PlusMenu scope={scope} group={group} align={slot === DockPlusSlot.End ? "end" : "start"} /> : null}
    </span>
  );
}
