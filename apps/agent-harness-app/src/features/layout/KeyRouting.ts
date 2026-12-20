import { DockCommand } from "./Constants";
import { RESERVED_APP_CHORDS, activeBindings, chordOf, commandOfKey } from "./Keymap";
import type { DockBindings, DockKeyEvent } from "./Keymap";


export const KeyHandler = { Dock: "dock", App: "app", Terminal: "terminal", Browser: "browser", None: "none" } as const;
export type KeyHandler = (typeof KeyHandler)[keyof typeof KeyHandler];

export type KeyContext = { readonly terminalFocused: boolean; readonly dialogOpen: boolean; readonly editableFocused: boolean; readonly browserFocused?: boolean };
export type KeyRoute = { readonly handler: KeyHandler; readonly command?: DockCommand };

export const APP_CHORDS: readonly string[] = RESERVED_APP_CHORDS;

export const TERMINAL_ESCAPE_APP_CHORDS: readonly string[] = ["Ctrl+K"];
export const TERMINAL_ESCAPE_COMMANDS: readonly DockCommand[] = [
  DockCommand.ReopenClosedTab,
  DockCommand.FocusLeft,
  DockCommand.FocusRight,
  DockCommand.FocusUp,
  DockCommand.FocusDown,
  DockCommand.FocusNext,
  DockCommand.JumpNextBlocked,
  DockCommand.ShowNeedsYou,
];

const asCtrl = (event: DockKeyEvent): DockKeyEvent => (event.metaKey ? { ...event, metaKey: false, ctrlKey: true } : event);

export function resolveKey(event: DockKeyEvent, context: KeyContext, bindings: DockBindings = activeBindings()): KeyRoute {
  const appChord = chordOf(asCtrl(event));
  const isApp = appChord !== null && APP_CHORDS.includes(appChord);
  const command = isApp ? null : commandOfKey(event, bindings);
  if (context.dialogOpen) {
    return { handler: KeyHandler.None };
  }
  if (context.terminalFocused) {
    if (isApp && TERMINAL_ESCAPE_APP_CHORDS.includes(appChord)) {
      return { handler: KeyHandler.App };
    }
    if (command !== null && TERMINAL_ESCAPE_COMMANDS.includes(command)) {
      return { handler: KeyHandler.Dock, command };
    }
    return { handler: KeyHandler.Terminal };
  }
  if (isApp) {
    return { handler: KeyHandler.App };
  }
  if (command !== null) {
    return { handler: KeyHandler.Dock, command };
  }
  return { handler: context.browserFocused === true ? KeyHandler.Browser : KeyHandler.None };
}
