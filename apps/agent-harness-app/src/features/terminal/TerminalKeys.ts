import { chordOf } from "../layout/Keymap";
import type { DockKeyEvent } from "../layout/Keymap";
import { DOCK_KEYMAP } from "../layout/Keymap";
import { ESCAPE_WINDOW_MS } from "./Constants";


export type KeyDestination = "terminal" | "app" | "leave";
export type EscapeState = { readonly escapeAt: number | null };
export const NO_ESCAPE: EscapeState = { escapeAt: null };

const dockChords: ReadonlySet<string> = new Set(DOCK_KEYMAP.map((binding) => binding.keys));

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

export const isSearchChord = (event: DockKeyEvent): boolean => event.ctrlKey && event.shiftKey && !event.altKey && !event.metaKey && event.key.toLowerCase() === "f";
