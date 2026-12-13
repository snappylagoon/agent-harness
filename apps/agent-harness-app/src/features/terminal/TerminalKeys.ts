import { chordOf } from "../layout/Keymap";
import type { DockKeyEvent } from "../layout/Keymap";
import { DOCK_KEYMAP } from "../layout/Keymap";
import { ESCAPE_WINDOW_MS } from "./Constants";

// Who gets a key while a terminal has the keyboard (pure). The terminal gets every key first: Ctrl+B, Ctrl+K, Ctrl+W, Alt+Left and the rest are the
// shell's, not the app's. The escape set that still reaches the app is small and documented (docs/APP.md): the dock chords of `DOCK_KEYMAP`
// (Ctrl+Alt plus a letter or an arrow) and Escape twice in a row, which leaves the terminal for the pane (a third Escape then restores a maximised pane).

export type KeyDestination = "terminal" | "app" | "leave";
/** The time of the last Escape that went to the shell, or null. */
export type EscapeState = { readonly escapeAt: number | null };
export const NO_ESCAPE: EscapeState = { escapeAt: null };

const dockChords: ReadonlySet<string> = new Set(DOCK_KEYMAP.map((binding) => binding.keys));

/** Where a key event goes, and the escape state after it. `now` is the time of the event in milliseconds. */
export function routeKey(event: DockKeyEvent, state: EscapeState, now: number): { readonly to: KeyDestination; readonly next: EscapeState } {
  if (event.key === "Escape" && !event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey) {
    if (state.escapeAt !== null && now - state.escapeAt <= ESCAPE_WINDOW_MS) {
      return { to: "leave", next: NO_ESCAPE };
    }
    return { to: "terminal", next: { escapeAt: now } };
  }
  const chord = chordOf(event);
  if (chord !== null && dockChords.has(chord)) {
    return { to: "app", next: NO_ESCAPE };
  }
  return { to: "terminal", next: NO_ESCAPE };
}

/** The terminal's own search chord (Ctrl+F is the shell's: readline moves the cursor forward). */
export const isSearchChord = (event: DockKeyEvent): boolean => event.ctrlKey && event.shiftKey && !event.altKey && !event.metaKey && event.key.toLowerCase() === "f";
