// The paths of the sessions screens. Each screen folder keeps its own `paths.ts`; another screen that links here imports this file
// (never the screen's components).
/** The new-session landing (the sidebar's "Sessions"): the last used sessions and the composer of a first message. */
export const SESSIONS_ROUTE = "/sessions";
/** The full list of sessions (filter, delete, the new-session dialog). Matched before `/sessions/:id`. */
export const SESSIONS_ALL_ROUTE = "/sessions/all";
export const SESSION_ROUTE = "/sessions/:id";
/** The command palette's "New session": the landing focuses its composer when it sees `new=1` in the hash query, then drops the query. */
export const NEW_SESSION_PATH = "/sessions?new=1";
export const NEW_SESSION_PARAM = "new";
