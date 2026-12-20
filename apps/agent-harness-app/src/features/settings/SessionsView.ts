import { settingsAddress } from "./SettingsNav";
import { LEGACY_HOOKS_TAB, SessionsView, VIEW_PARAM, viewQueryValue } from "../operations/View";


export function withView(address: string, view: SessionsView): string {
  const at = address.indexOf("?");
  const path = at === -1 ? address : address.slice(0, at);
  const query = new URLSearchParams(at === -1 ? "" : address.slice(at + 1));
  if (query.get("tab") === LEGACY_HOOKS_TAB) query.set("tab", "types");
  const value = viewQueryValue(view);
  if (value === null) {
    query.delete(VIEW_PARAM);
  } else {
    query.set(VIEW_PARAM, value);
  }
  const text = query.toString();
  return text === "" ? path : `${path}?${text}`;
}

export const ARCHIVED_SESSIONS_ADDRESS = withView(settingsAddress("types"), SessionsView.Archived);
