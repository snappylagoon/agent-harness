import { ownerOf } from "./Slots";
import { getActions, getSession, noteTurnedOff, setCrashes } from "./Session";


export const CRASH_LIMIT = 3;
export const UI_PLUGINS_OWNER = "ui-plugins";

export function pluginOfEntry(id: string): string | null {
  if (ownerOf(id) !== UI_PLUGINS_OWNER) {
    return null;
  }
  const name = id.slice(UI_PLUGINS_OWNER.length + 1).split(".")[0] ?? "";
  return name === "" ? null : name;
}

export function recordCrash(id: string): boolean {
  const owner = ownerOf(id);
  if (owner === null || owner === "app") {
    return false;
  }
  const plugin = pluginOfEntry(id);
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

export const recordPluginCrash = (plugin: string): boolean => recordCrash(`${UI_PLUGINS_OWNER}/${plugin}.module`);
