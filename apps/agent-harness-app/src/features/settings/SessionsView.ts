import { settingsAddress } from "./SettingsNav";
import { SessionsView, VIEW_PARAM, viewQueryValue } from "../operations/View";

// The address of a view of the Sessions page: the address with its `view` set (the general view leaves it out), every other parameter kept.

export function withView(address: string, view: SessionsView): string {
  const at = address.indexOf("?");
  const path = at === -1 ? address : address.slice(0, at);
  const query = new URLSearchParams(at === -1 ? "" : address.slice(at + 1));
  const value = viewQueryValue(view);
  if (value === null) {
    query.delete(VIEW_PARAM);
  } else {
    query.set(VIEW_PARAM, value);
  }
  const text = query.toString();
  return text === "" ? path : `${path}?${text}`;
}

/** Settings > Sessions > Archived: where the archived sessions are listed (the sidebar and the composer link here). */
export const ARCHIVED_SESSIONS_ADDRESS = withView(settingsAddress("types"), SessionsView.Archived);
