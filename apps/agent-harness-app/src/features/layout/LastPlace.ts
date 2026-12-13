import { clearPluginState, readPluginState, writePluginState } from "../../lib/PluginState";
import { LAST_CHAT_KEY, LAYOUT_OWNER } from "./Constants";

// The chat the person left the app on (the address of the focused chat pane), kept so the next start opens the dock there instead of on a new chat. Read once at
// start (`startPath`), written by the dock when the focused chat changes, forgotten when the dock is empty. Only the session id is kept: the panes are the layout's.

const SESSION_PATH = /^\/sessions\/([^/?#]+)$/;

/** Remember the address of the focused chat; an address that is not a chat's (or null: no pane left) forgets it. */
export function rememberLastChat(path: string | null): void {
  if (path !== null && SESSION_PATH.test(path)) {
    writePluginState(LAYOUT_OWNER, LAST_CHAT_KEY, path);
  } else {
    clearPluginState(LAYOUT_OWNER, LAST_CHAT_KEY);
  }
}

/**
 * Keep the remembered chat to a chat that still has a pane: the focused chat when the focus is on one; when it is on another kind of pane (a browser, a terminal) and the
 * remembered chat was closed, the first chat left (so a restart does not reopen the chat that was closed). `open` is the sessions of the chat panes, in layout order; with
 * none open nothing changes here (closing the last pane forgets the chat: `rememberLastChat(null)`).
 */
export function settleLastChat(focusedSession: string | null, open: readonly string[]): void {
  if (focusedSession !== null) {
    rememberLastChat(`/sessions/${focusedSession}`);
    return;
  }
  const saved = readPluginState<unknown>(LAYOUT_OWNER, LAST_CHAT_KEY);
  const first = open[0];
  if (first !== undefined && !(typeof saved === "string" && open.some((id) => saved === `/sessions/${id}`))) {
    rememberLastChat(`/sessions/${first}`);
  }
}

/** The address the app opens on when it starts with none: the remembered chat while the dock is on, else `home` (the new-chat landing). */
export function startPath(home: string, dock: boolean): string {
  const saved = dock ? readPluginState<unknown>(LAYOUT_OWNER, LAST_CHAT_KEY) : null;
  return typeof saved === "string" && SESSION_PATH.test(saved) ? saved : home;
}
