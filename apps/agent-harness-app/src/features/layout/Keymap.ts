import { readPluginState, writePluginState } from "../../lib/PluginState";
import { DockCommand } from "./Constants";
import { layoutLabel } from "./LayoutCommands";

// The dock's keyboard commands. `DOCK_KEYMAP` is the DEFAULT table (pure): Ctrl+Shift+T to reopen, and Ctrl+Alt chords on letters and arrows (no punctuation: AltGr types it on many layouts), not plain typing, and not Alt+Left (Back).
// A person can rebind a command (`bindingsWith`, kept per window through `lib/PluginState.ts`); `validateChord` and `conflictsOf` keep a binding off a reserved app chord and off another command's chord,
// and an override that fails either is ignored on load (the default wins). Esc is not in the table: it restores a maximised pane only (`restoresOnEscape`).
// A focused terminal gets every key first (`features/terminal/TerminalKeys.ts`): only these chords and Escape twice reach the app from it.

export type DockKeyEvent = { readonly key: string; readonly ctrlKey: boolean; readonly altKey: boolean; readonly shiftKey: boolean; readonly metaKey: boolean };
export type DockBinding = { readonly id: DockCommand; readonly label: string; readonly keys: string };
export type DockBindings = Readonly<Record<DockCommand, string>>;

export const DOCK_KEYMAP: readonly DockBinding[] = [
  { id: DockCommand.SplitRight, label: "Split right", keys: "Ctrl+Alt+R" },
  { id: DockCommand.SplitDown, label: "Split down", keys: "Ctrl+Alt+D" },
  { id: DockCommand.ClosePane, label: "Close pane", keys: "Ctrl+Alt+W" },
  { id: DockCommand.ReopenClosedTab, label: "Reopen closed tab", keys: "Ctrl+Shift+T" },
  { id: DockCommand.FocusLeft, label: "Focus pane on the left", keys: "Ctrl+Alt+ArrowLeft" },
  { id: DockCommand.FocusRight, label: "Focus pane on the right", keys: "Ctrl+Alt+ArrowRight" },
  { id: DockCommand.FocusUp, label: "Focus pane above", keys: "Ctrl+Alt+ArrowUp" },
  { id: DockCommand.FocusDown, label: "Focus pane below", keys: "Ctrl+Alt+ArrowDown" },
  { id: DockCommand.FocusNext, label: "Focus next pane", keys: "Ctrl+Alt+N" },
  { id: DockCommand.ToggleMaximize, label: "Maximize or restore pane", keys: "Ctrl+Alt+M" },
  { id: DockCommand.OpenBrowser, label: "Open browser pane", keys: "Ctrl+Alt+B" },
  { id: DockCommand.OpenChanges, label: "Open changes pane", keys: "Ctrl+Alt+C" },
  { id: DockCommand.JumpNextBlocked, label: "Jump to next blocked", keys: "Ctrl+Alt+J" },
  { id: DockCommand.ShowNeedsYou, label: "Show Needs you", keys: "Ctrl+Alt+Y" },
  // D13: layout chords. Swap and grow take Shift with the arrow or the vim letter (H J K L), so they never meet the focus arrows or Jump (Ctrl+Alt+J).
  { id: DockCommand.NextPreset, label: layoutLabel(DockCommand.NextPreset), keys: "Ctrl+Alt+L" },
  { id: DockCommand.Equalize, label: layoutLabel(DockCommand.Equalize), keys: "Ctrl+Alt+E" },
  { id: DockCommand.Rotate, label: layoutLabel(DockCommand.Rotate), keys: "Ctrl+Alt+O" },
  { id: DockCommand.SwapLeft, label: layoutLabel(DockCommand.SwapLeft), keys: "Ctrl+Alt+Shift+ArrowLeft" },
  { id: DockCommand.SwapRight, label: layoutLabel(DockCommand.SwapRight), keys: "Ctrl+Alt+Shift+ArrowRight" },
  { id: DockCommand.SwapUp, label: layoutLabel(DockCommand.SwapUp), keys: "Ctrl+Alt+Shift+ArrowUp" },
  { id: DockCommand.SwapDown, label: layoutLabel(DockCommand.SwapDown), keys: "Ctrl+Alt+Shift+ArrowDown" },
  { id: DockCommand.GrowLeft, label: layoutLabel(DockCommand.GrowLeft), keys: "Ctrl+Alt+Shift+H" },
  { id: DockCommand.GrowRight, label: layoutLabel(DockCommand.GrowRight), keys: "Ctrl+Alt+Shift+L" },
  { id: DockCommand.GrowUp, label: layoutLabel(DockCommand.GrowUp), keys: "Ctrl+Alt+Shift+K" },
  { id: DockCommand.GrowDown, label: layoutLabel(DockCommand.GrowDown), keys: "Ctrl+Alt+Shift+J" },
];

export const DEFAULT_BINDINGS: DockBindings = Object.fromEntries(DOCK_KEYMAP.map((binding) => [binding.id, binding.keys])) as DockBindings;

const normalizedKey = (key: string): string => (key.length === 1 ? key.toUpperCase() : key);

/** The chord of an event as the tables spell it (`Ctrl+Alt+Shift+Key`), or null when it has neither Ctrl nor Alt, or has Meta. */
export function chordOf(event: DockKeyEvent): string | null {
  // Synthetic key events (autofill, some IMEs) can arrive with no `key`.
  if ((!event.ctrlKey && !event.altKey) || event.metaKey || typeof event.key !== "string") {
    return null;
  }
  return `${event.ctrlKey ? "Ctrl+" : ""}${event.altKey ? "Alt+" : ""}${event.shiftKey ? "Shift+" : ""}${normalizedKey(event.key)}`;
}

const MODIFIERS = ["Ctrl", "Alt", "Shift"] as const;
const KEY_NAME = /^(?:[A-Z0-9]|Arrow(?:Left|Right|Up|Down)|F(?:[1-9]|1[0-2]))$/;

/** A chord a command may be bound to: Ctrl and/or Alt (Shift allowed), no Meta, one key that is a letter, a digit, an arrow or F1 to F12 (no punctuation, no bare letter), spelled as `chordOf` spells it. */
export function validateChord(chord: string): boolean {
  const parts = chord.split("+");
  const key = parts.pop() ?? "";
  const modifiers = parts.filter((part) => (MODIFIERS as readonly string[]).includes(part));
  const canonical = MODIFIERS.filter((modifier) => modifiers.includes(modifier));
  return KEY_NAME.test(key) && modifiers.length === parts.length && canonical.length === parts.length && canonical.join("+") === parts.join("+") && (parts.includes("Ctrl") || parts.includes("Alt"));
}

/** The defaults with the overrides of a person laid over them. */
export const bindingsWith = (overrides: Partial<Record<DockCommand, string>>): DockBindings => ({ ...DEFAULT_BINDINGS, ...overrides });

/** A clash: `command` is on `chord`, which `other` also holds (`other` null: the chord is reserved by the app). */
export type ChordConflict = { readonly chord: string; readonly command: DockCommand; readonly other: DockCommand | null };

export function conflictsOf(bindings: DockBindings, reserved: readonly string[]): readonly ChordConflict[] {
  const found: ChordConflict[] = [];
  const entries = Object.entries(bindings) as [DockCommand, string][];
  entries.forEach(([command, chord], index) => {
    if (reserved.includes(chord)) {
      found.push({ chord, command, other: null });
    }
    for (const [other, otherChord] of entries.slice(index + 1)) {
      if (otherChord === chord) {
        found.push({ chord, command, other });
      }
    }
  });
  return found;
}

/** The text of a clash for the settings row. */
export const describeConflict = (conflict: ChordConflict): string =>
  conflict.other === null ? `${conflict.chord} is used by the app` : `${conflict.chord} is also bound to ${DOCK_KEYMAP.find((binding) => binding.id === conflict.other)?.label ?? conflict.other}`;

// The overrides of this window, kept through the `lib/PluginState.ts` seam (the layout code never touches the browser storage itself): every read and write is guarded there.
// RESERVED_APP_CHORDS lives here (not in KeyRouting) so a load can refuse a reserved chord without a cycle.
/** The right sidebar's toggle: the left one's Ctrl+B with Shift (Cmd+Shift+B on macOS). Not a dock command: the dock's chords are all Ctrl+Alt. */
export const RIGHT_SIDEBAR_CHORD = "Ctrl+Shift+B";
/** The composer's dictation chord (features/dictation/Shortcut.ts: a quick tap toggles, a hold is push to talk). Not a dock command, and no dock command may take it. */
export const DICTATION_CHORD = "Ctrl+Alt+V";
export const RESERVED_APP_CHORDS: readonly string[] = ["Ctrl+B", RIGHT_SIDEBAR_CHORD, "Ctrl+K", "Alt+ArrowLeft", "Ctrl+W", DICTATION_CHORD];

/** The owner and key of the overrides in `lib/PluginState.ts` (`agh.plugin.app.dock-keys`). */
export const BINDINGS_STATE_OWNER = "app";
export const BINDINGS_STATE_KEY = "dock-keys";
const listeners = new Set<() => void>();
let overridesSnapshot: Readonly<Partial<Record<DockCommand, string>>> | null = null;
let activeSnapshot: DockBindings | null = null;

const commands: readonly string[] = Object.values(DockCommand);

/** The stored overrides that are valid and clash with nothing; anything else is dropped (the default wins). */
export function acceptedOverrides(stored: unknown): Partial<Record<DockCommand, string>> {
  if (typeof stored !== "object" || stored === null) {
    return {};
  }
  const candidate: Partial<Record<DockCommand, string>> = {};
  for (const [command, chord] of Object.entries(stored)) {
    if (commands.includes(command) && typeof chord === "string" && validateChord(chord)) {
      candidate[command as DockCommand] = chord;
    }
  }
  let accepted: Partial<Record<DockCommand, string>> = {};
  for (const [command, chord] of Object.entries(candidate) as [DockCommand, string][]) {
    const next = { ...accepted, [command]: chord };
    if (conflictsOf(bindingsWith(next), RESERVED_APP_CHORDS).length === 0) {
      accepted = next;
    }
  }
  return accepted;
}

function loadOverrides(): Partial<Record<DockCommand, string>> {
  try {
    return acceptedOverrides(readPluginState<unknown>(BINDINGS_STATE_OWNER, BINDINGS_STATE_KEY));
  } catch {
    return {};
  }
}

export function overrides(): Readonly<Partial<Record<DockCommand, string>>> {
  overridesSnapshot ??= loadOverrides();
  return overridesSnapshot;
}

/** The bindings in force in this window. */
export function activeBindings(): DockBindings {
  activeSnapshot ??= bindingsWith(overrides());
  return activeSnapshot;
}

/** The default table with the active chords: what the palette and the settings list. */
export const activeKeymap = (): readonly DockBinding[] => DOCK_KEYMAP.map((binding) => ({ ...binding, keys: activeBindings()[binding.id] }));

/** Set (a chord) or clear (null) one override; returns the text of why it was refused, else null. */
export function setBinding(command: DockCommand, chord: string | null): string | null {
  const next = { ...overrides() };
  if (chord === null || chord === DEFAULT_BINDINGS[command]) {
    delete next[command];
  } else {
    if (!validateChord(chord)) {
      return `${chord} is not a valid shortcut`;
    }
    next[command] = chord;
    const clash = conflictsOf(bindingsWith(next), RESERVED_APP_CHORDS).find((conflict) => conflict.command === command || conflict.other === command);
    if (clash !== undefined) {
      return describeConflict(clash);
    }
  }
  overridesSnapshot = next;
  activeSnapshot = null;
  writePluginState(BINDINGS_STATE_OWNER, BINDINGS_STATE_KEY, next); // never throws: without storage the choice holds until the window closes
  listeners.forEach((listener) => listener());
  return null;
}

/** Forget what is in memory (the tests, which swap the storage under it). */
export function resetBindings(): void {
  overridesSnapshot = null;
  activeSnapshot = null;
  listeners.forEach((listener) => listener());
}

export function subscribeBindings(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The dock command a key event asks for, if any (the active bindings unless given). */
export function commandOfKey(event: DockKeyEvent, bindings: DockBindings = activeBindings()): DockCommand | null {
  const chord = chordOf(event);
  return chord === null ? null : ((Object.entries(bindings) as [DockCommand, string][]).find(([, keys]) => keys === chord)?.[0] ?? null);
}

/** Esc restores only when a pane is maximised; otherwise it is left alone. */
export const restoresOnEscape = (event: Pick<DockKeyEvent, "key">, maximized: string | null): boolean => event.key === "Escape" && maximized !== null;
