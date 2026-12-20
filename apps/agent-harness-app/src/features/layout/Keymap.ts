import { readPluginState, writePluginState } from "../../lib/PluginState";
import { DockCommand } from "./Constants";
import { layoutLabel } from "./LayoutCommands";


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

export function chordOf(event: DockKeyEvent): string | null {
  if ((!event.ctrlKey && !event.altKey) || event.metaKey || typeof event.key !== "string") {
    return null;
  }
  return `${event.ctrlKey ? "Ctrl+" : ""}${event.altKey ? "Alt+" : ""}${event.shiftKey ? "Shift+" : ""}${normalizedKey(event.key)}`;
}

const MODIFIERS = ["Ctrl", "Alt", "Shift"] as const;
const KEY_NAME = /^(?:[A-Z0-9]|Arrow(?:Left|Right|Up|Down)|F(?:[1-9]|1[0-2]))$/;

export function validateChord(chord: string): boolean {
  const parts = chord.split("+");
  const key = parts.pop() ?? "";
  const modifiers = parts.filter((part) => (MODIFIERS as readonly string[]).includes(part));
  const canonical = MODIFIERS.filter((modifier) => modifiers.includes(modifier));
  return KEY_NAME.test(key) && modifiers.length === parts.length && canonical.length === parts.length && canonical.join("+") === parts.join("+") && (parts.includes("Ctrl") || parts.includes("Alt"));
}

export const bindingsWith = (overrides: Partial<Record<DockCommand, string>>): DockBindings => ({ ...DEFAULT_BINDINGS, ...overrides });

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

export const describeConflict = (conflict: ChordConflict): string =>
  conflict.other === null ? `${conflict.chord} is used by the app` : `${conflict.chord} is also bound to ${DOCK_KEYMAP.find((binding) => binding.id === conflict.other)?.label ?? conflict.other}`;

export const RIGHT_SIDEBAR_CHORD = "Ctrl+Shift+B";
export const DICTATION_CHORD = "Ctrl+Alt+V";
export const RESERVED_APP_CHORDS: readonly string[] = ["Ctrl+B", RIGHT_SIDEBAR_CHORD, "Ctrl+K", "Alt+ArrowLeft", "Ctrl+W", DICTATION_CHORD];

export const BINDINGS_STATE_OWNER = "app";
export const BINDINGS_STATE_KEY = "dock-keys";
const listeners = new Set<() => void>();
let overridesSnapshot: Readonly<Partial<Record<DockCommand, string>>> | null = null;
let activeSnapshot: DockBindings | null = null;

const commands: readonly string[] = Object.values(DockCommand);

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

export function activeBindings(): DockBindings {
  activeSnapshot ??= bindingsWith(overrides());
  return activeSnapshot;
}

export const activeKeymap = (): readonly DockBinding[] => DOCK_KEYMAP.map((binding) => ({ ...binding, keys: activeBindings()[binding.id] }));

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
  writePluginState(BINDINGS_STATE_OWNER, BINDINGS_STATE_KEY, next);
  listeners.forEach((listener) => listener());
  return null;
}

export function resetBindings(): void {
  overridesSnapshot = null;
  activeSnapshot = null;
  listeners.forEach((listener) => listener());
}

export function subscribeBindings(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function commandOfKey(event: DockKeyEvent, bindings: DockBindings = activeBindings()): DockCommand | null {
  const chord = chordOf(event);
  return chord === null ? null : ((Object.entries(bindings) as [DockCommand, string][]).find(([, keys]) => keys === chord)?.[0] ?? null);
}

export const restoresOnEscape = (event: Pick<DockKeyEvent, "key">, maximized: string | null): boolean => event.key === "Escape" && maximized !== null;
