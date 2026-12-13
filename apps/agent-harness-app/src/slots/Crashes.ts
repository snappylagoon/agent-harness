import { ownerOf } from "./Slots";
import { getActions, getSession, noteTurnedOff, setCrashes } from "./Session";

// The crash counter (docs/specs/UI_PLUGINS_PLAN.md, 6.5): every time a plugin's entry throws while rendering, its owner's count goes up. At three in one
// session the plugin is turned off (`ui.plugins.set_status`) and the banner says so. An owner that is not a `ui-plugins` row is only counted and named:
// the app has no call that turns off a plugin of the host's plugin file.

export const CRASH_LIMIT = 3;
/** The plugin rows whose entries are `<plugin>.<entry>` and whose plugins `ui.plugins.set_status` can turn off. */
export const UI_PLUGINS_OWNER = "ui-plugins";

/** The UI plugin an entry id belongs to (`ui-plugins/<plugin>.<entry>`), or null when the owner is not the `ui-plugins` row. */
export function pluginOfEntry(id: string): string | null {
  if (ownerOf(id) !== UI_PLUGINS_OWNER) {
    return null;
  }
  const name = id.slice(UI_PLUGINS_OWNER.length + 1).split(".")[0] ?? "";
  return name === "" ? null : name;
}

/** Count one crash of the entry `id`. Returns whether it turned the plugin off. */
export function recordCrash(id: string): boolean {
  const owner = ownerOf(id);
  if (owner === null || owner === "app") {
    return false;
  }
  const plugin = pluginOfEntry(id);
  // Crashes of a UI plugin are counted by the plugin (one plugin of the row must not turn off another).
  const bucket = plugin === null ? owner : `${owner}/${plugin}`;
  const crashes = getSession().crashes;
  const count = (crashes[bucket] ?? 0) + 1;
  setCrashes({ ...crashes, [bucket]: count });
  if (count !== CRASH_LIMIT) {
    return false;
  }
  noteTurnedOff(plugin ?? owner);
  const disable = getActions()?.disable;
  if (plugin !== null && disable !== undefined) {
    void disable(plugin).catch((error: unknown) => console.error(`UI plugin "${plugin}" could not be turned off`, error));
  }
  return plugin !== null;
}

/** Count one crash against the UI plugin `plugin` (an error whose script came from its module). Returns whether it turned the plugin off. */
export const recordPluginCrash = (plugin: string): boolean => recordCrash(`${UI_PLUGINS_OWNER}/${plugin}.module`);
