import { DockCommand } from "./Constants";
import { RESERVED_APP_CHORDS, activeBindings, chordOf, commandOfKey } from "./Keymap";
import type { DockBindings, DockKeyEvent } from "./Keymap";

// Who gets a key (pure). The app's own chords are reserved: Ctrl+B toggles the sidebar, Ctrl+K opens the palette, Alt+ArrowLeft is Back, Ctrl+W closes the tab or window (never the dock's
// pane: the dock's close is Ctrl+Alt+W). A focused terminal gets every key except the escape set below. A key typed in a dialog is left to the dialog.

export const KeyHandler = { Dock: "dock", App: "app", Terminal: "terminal", Browser: "browser", None: "none" } as const;
export type KeyHandler = (typeof KeyHandler)[keyof typeof KeyHandler];

// `editableFocused` is carried for the callers that want it (the composer is the usual focus, and a Ctrl+Alt chord is not typing, so it does not block a dock chord).
export type KeyContext = { readonly terminalFocused: boolean; readonly dialogOpen: boolean; readonly editableFocused: boolean; readonly browserFocused?: boolean };
export type KeyRoute = { readonly handler: KeyHandler; readonly command?: DockCommand };

/** The chords of the app (the keys of `RESERVED_APP_CHORDS`): kept by the app, never taken by a dock command. */
export const APP_CHORDS: readonly string[] = RESERVED_APP_CHORDS;

/**
 * The escape set of a focused terminal: the one app chord and the dock commands that still reach the app. Ctrl+K (the palette) and the dock commands that move between panes or show what
 * needs you; every other key, Ctrl+B, Ctrl+W and Alt+ArrowLeft included, goes to the shell (readline uses them). Split, close and maximise are typed in the terminal's pane with the palette.
 */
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

// Cmd on macOS stands where Ctrl stands for the app's chords.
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
