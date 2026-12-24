import { useQuery } from "@tanstack/react-query";
import { listAllSessions } from "../sessions/ListAll";
import { useCallback, useEffect, useState } from "react";

import { Command, CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { navigate, pathFor } from "../../router/Router";
import type { RouteDef } from "../../router/Router";
import { usePaneEntries } from "../../slots/Entries";
import { Slot } from "../../slots/Slot";
import { UiSlot } from "../../slots/Slots";
import { SESSION_ROUTE } from "../../screens/sessions/paths";
import { ATTENTION_TEXT } from "../attention/Attention";
import { jumpToNextBlocked, useAttention } from "../attention/useAttention";
import { OPEN_PLUGIN_PANE_LABEL } from "../layout/Constants";
import { LAYOUT_COMMANDS } from "../layout/LayoutCommands";
import type { LayoutScope } from "../layout/Layout";
import { SaveLayoutDialog } from "../layout/SaveLayoutDialog";
import { deleteSavedLayout, useSavedLayouts } from "../layout/SavedLayoutsStore";
import { applySavedLayoutOnDock, dockScope, openPluginPaneOnDock, runDockCommand } from "../layout/useDockKeys";
import { useFlag } from "../settings/Flags";
import { useActiveKeymap } from "../settings/KeyBindings";
import { TerminalCommand } from "../terminal/Constants";
import { useTerminalsAvailable } from "../terminal/Available";
import { openTerminal } from "../terminal/OpenTerminal";
import { useTheme } from "../theme/ThemeProvider";
import { placesOf, sessionSearchText } from "./Palette";
import {nativeShellCommands,NativeShellCommandKind} from "../browser/ShellCommands";
import { setRebuildDialogOpen } from "../rebuild/Dialog";
import { REBUILD_TEXT, RebuildDialog, useRebuildDone } from "../rebuild/RebuildDialog";
import { useRebuild } from "../rebuild/useRebuild";


export function CommandPalette({ routes }: { routes: readonly RouteDef[] }) {
  const client = useClient();
  const { resolved, setChoice } = useTheme();
  const [open, setOpen] = useState(false);
  useEffect(()=>nativeShellCommands.listen(NativeShellCommandKind.Palette,()=>setOpen(value=>!value)),[]);
  const [saving, setSaving] = useState<LayoutScope | null>(null);
  const scope = open ? dockScope() : null;
  const saved = useSavedLayouts(scope);
  const dock = useFlag("dockEnabled");
  const keymap = useActiveKeymap();
  const { count: blocked } = useAttention();
  const terminals = useTerminalsAvailable();
  const pluginPanes = usePaneEntries().filter((entry) => entry.replaces === undefined);
  const rebuild = useRebuild(false);
  useRebuildDone();
  const sessions = useQuery({ queryKey: keys.sessions.list(), queryFn: () => listAllSessions(client, {}), enabled: open });

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() === "k" && (event.ctrlKey || event.metaKey) && !event.shiftKey) {
        event.preventDefault();
        setOpen((value) => !value);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const run = useCallback((action: () => void) => {
    setOpen(false);
    action();
  }, []);

  return (
    <>
      <CommandDialog open={open} onOpenChange={setOpen} title="Command palette" description="Go to a screen, open a session, or change the theme.">
        <Command>
          <CommandInput placeholder="Type a command or a session title" />
          <CommandList>
            <CommandEmpty>Nothing matches.</CommandEmpty>
            <CommandGroup heading="Go to">
              {placesOf(routes).map((place) => (
                <CommandItem key={place.id} value={`Go to ${place.label}`} onSelect={() => run(() => navigate(place.path))}>
                  {place.label}
                </CommandItem>
              ))}
            </CommandGroup>
            <CommandGroup heading="Actions">
              <Slot slot={UiSlot.PaletteItem} ctx={{ run, theme: resolved, setTheme: setChoice }} />
              {rebuild.info.available ? (
                <CommandItem value={REBUILD_TEXT.title} onSelect={() => run(() => setRebuildDialogOpen(true))}>
                  {REBUILD_TEXT.title}
                </CommandItem>
              ) : null}
            </CommandGroup>
            {dock && blocked > 0 ? (
              <CommandGroup heading={ATTENTION_TEXT.needsYou}>
                <CommandItem value={ATTENTION_TEXT.jumpToNextBlocked} onSelect={() => run(() => void jumpToNextBlocked())}>
                  <span>{ATTENTION_TEXT.jumpToNextBlocked}</span>
                  <span className="ml-auto text-xs text-muted-foreground">{blocked}</span>
                </CommandItem>
              </CommandGroup>
            ) : null}
            {dock ? (
              <CommandGroup heading="Dock">
                {keymap.map((binding) => (
                  <CommandItem key={binding.id} value={`Dock ${binding.label}`} onSelect={() => run(() => runDockCommand(binding.id))}>
                    <span>{binding.label}</span>
                    <span className="ml-auto text-xs text-muted-foreground">{binding.keys}</span>
                  </CommandItem>
                ))}
                {LAYOUT_COMMANDS.filter((command) => !keymap.some((binding) => binding.id === command.id)).map((command) => (
                  <CommandItem key={command.id} value={`Dock ${command.label}`} onSelect={() => run(() => runDockCommand(command.id))}>
                    {command.label}
                  </CommandItem>
                ))}
                {scope === null ? null : (
                  <CommandItem value="Dock Layout: save as ..." onSelect={() => run(() => setSaving(scope))}>
                    Layout: save as ...
                  </CommandItem>
                )}
                {saved.map((layout) => (
                  <CommandItem key={`apply:${layout.name}`} value={`Dock Layout: apply ${layout.name}`} onSelect={() => run(() => applySavedLayoutOnDock(layout.name))}>
                    Layout: apply {layout.name}
                  </CommandItem>
                ))}
                {saved.map((layout) => (
                  <CommandItem key={`delete:${layout.name}`} value={`Dock Layout: delete ${layout.name}`} onSelect={() => run(() => scope !== null && deleteSavedLayout(scope, layout.name))}>
                    Layout: delete {layout.name}
                  </CommandItem>
                ))}
                {pluginPanes.map((entry) => (
                  <CommandItem key={entry.id} value={`Dock ${OPEN_PLUGIN_PANE_LABEL}: ${entry.label}`} onSelect={() => run(() => openPluginPaneOnDock(entry.id, entry.label ?? entry.id))}>
                    {OPEN_PLUGIN_PANE_LABEL}: {entry.label}
                  </CommandItem>
                ))}
                {terminals
                  ? [
                      { label: TerminalCommand.New, here: false },
                      { label: TerminalCommand.NewHere, here: true },
                    ].map((item) => (
                      <CommandItem key={item.label} value={`Dock ${item.label}`} onSelect={() => run(() => void openTerminal(client, { here: item.here }))}>
                        {item.label}
                      </CommandItem>
                    ))
                  : null}
              </CommandGroup>
            ) : null}
            {(sessions.data ?? []).length === 0 ? null : (
              <CommandGroup heading="Sessions">
                {(sessions.data ?? []).map((session) => (
                  <CommandItem key={session.id} value={sessionSearchText(session)} onSelect={() => run(() => navigate(pathFor(SESSION_ROUTE, { id: session.id })))}>
                    {session.title ?? "Untitled session"}
                  </CommandItem>
                ))}
              </CommandGroup>
            )}
          </CommandList>
        </Command>
      </CommandDialog>
      <SaveLayoutDialog scope={saving} onClose={() => setSaving(null)} />
      <RebuildDialog />
    </>
  );
}
