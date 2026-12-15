import { useState, useSyncExternalStore } from "react";
import type { KeyboardEvent } from "react";

import { Button } from "@/components/ui/button";

import { activeBindings, activeKeymap, chordOf, DEFAULT_BINDINGS, setBinding, subscribeBindings } from "../layout/Keymap";
import type { DockBinding } from "../layout/Keymap";
import { SettingsCategory, SettingsGroup, SettingsRow } from "./Group";

// The "Keyboard shortcuts" section of the dock options: each dock command with its chord, an input that records the next chord pressed, and Reset.
// A chord that is not valid, that the app keeps (Ctrl+B, Ctrl+Shift+B, Ctrl+K, Alt+Left, Ctrl+W) or that another command holds is refused with the reason.

/** The dock keymap with the active chords; renders again when one is rebound. */
export function useActiveKeymap(): readonly DockBinding[] {
  useSyncExternalStore(subscribeBindings, activeBindings, activeBindings);
  return activeKeymap();
}

function ShortcutRow({ binding }: { binding: DockBinding }) {
  const [message, setMessage] = useState<string | null>(null);
  const record = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (["Control", "Alt", "Shift", "Meta", "Tab"].includes(event.key)) {
      return;
    }
    event.preventDefault();
    const chord = chordOf(event.nativeEvent);
    setMessage(chord === null ? "Press Ctrl or Alt with a letter, a digit or an arrow" : setBinding(binding.id, chord));
  };
  return (
    <SettingsRow label={binding.label} description={message ?? undefined}>
      <input
        readOnly
        aria-label={`Shortcut for ${binding.label}`}
        aria-invalid={message !== null}
        value={binding.keys}
        onKeyDown={record}
        className="h-8 w-48 rounded-md border bg-transparent px-2 text-sm"
      />
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={binding.keys === DEFAULT_BINDINGS[binding.id]}
        onClick={() => setMessage(setBinding(binding.id, null))}
      >
        Reset
      </Button>
    </SettingsRow>
  );
}

export function KeyboardShortcuts() {
  const keymap = useActiveKeymap();
  return (
    <SettingsCategory title="Keyboard shortcuts" description="Click a shortcut and press the new keys. Ctrl+B, Ctrl+Shift+B, Ctrl+K, Ctrl+W and Alt+Left stay with the app.">
      <SettingsGroup label="Keyboard shortcuts">
        {keymap.map((binding) => (
          <ShortcutRow key={binding.id} binding={binding} />
        ))}
      </SettingsGroup>
    </SettingsCategory>
  );
}
