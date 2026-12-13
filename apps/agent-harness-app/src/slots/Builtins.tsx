import { MoonIcon, PlusIcon, SunIcon } from "lucide-react";

import { CommandItem, CommandShortcut } from "@/components/ui/command";
import { registerTurnActions } from "../features/chat/TurnActionEntries";
import { registerSettingsTabs } from "../features/settings/SettingsTabs";
import { navigate } from "../router/Router";
import { registerHeaderActions } from "../screens/chat/HeaderActions";
import { NEW_SESSION_PATH } from "../screens/sessions/paths";
import { UiSlot } from "./Slots";
import type { SlotRegistry } from "./Slots";

// The built-ins the app registers itself (owner `app`, source `builtin`), so a slot's list is never empty and a plugin's entry sorts with them
// (docs/specs/UI_SLOTS.md): the palette's actions, the settings tabs, the chat header's buttons and the actions under a message. The sidebar's route
// buttons stay in the route registry (router/Routes.ts): that is where the built-in navigation lives.

/** Put the built-in palette actions into `registry`. Returns the remover of all of them. */
export function registerBuiltins(registry: SlotRegistry): () => void {
  const removers = [
    registry.register({
      slot: UiSlot.PaletteItem,
      id: "app/new-session",
      order: 0,
      label: "New session",
      render: (ctx) => (
        <CommandItem value="New session" onSelect={() => ctx.run(() => navigate(NEW_SESSION_PATH))}>
          <PlusIcon />
          New session
        </CommandItem>
      ),
    }),
    registry.register({
      slot: UiSlot.PaletteItem,
      id: "app/toggle-theme",
      order: 10,
      label: "Toggle theme",
      render: (ctx) => (
        <CommandItem value="Toggle theme" onSelect={() => ctx.run(() => ctx.setTheme(ctx.theme === "dark" ? "light" : "dark"))}>
          {ctx.theme === "dark" ? <SunIcon /> : <MoonIcon />}
          Toggle theme
          <CommandShortcut>{ctx.theme === "dark" ? "to light" : "to dark"}</CommandShortcut>
        </CommandItem>
      ),
    }),
    // The chat composer: replaceable by a plugin's entry (features/surfaces/ComposerSlot.tsx draws the winner, or the built-in). `render` is never
    // called: the slot component draws the built-in itself, since it needs the call site's props.
    registry.register({ slot: UiSlot.ChatComposer, id: "app/composer", order: 0, replaceable: true, label: "Composer", render: () => null }),
  ];
  removers.push(registerSettingsTabs(registry), registerHeaderActions(registry), registerTurnActions(registry));
  return () => removers.forEach((remove) => remove());
}
