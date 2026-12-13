// What a person may do to a session from the sidebar and the settings dialog, as plain data. "Archived" is the engine's `closed` state
// (`sessions.update` state, docs/AGENT_SESSIONS.md): the session is kept and readable, it just takes no new turn; "Restore" sets it `active`.

export const ARCHIVED_STATE = "closed";
export const LIVE_STATE = "active";

export const isArchived = (row: { readonly state: string }): boolean => row.state === ARCHIVED_STATE;

/** The engine sets no length for a title; the app keeps one to a line a list can show. */
export const MAX_TITLE = 120;

/** What is wrong with a title as typed (null when it is fine): it is trimmed first, and it may not be empty. */
export function titleProblem(text: string): string | null {
  const title = text.trim();
  if (title === "") {
    return "Give the session a name.";
  }
  return title.length > MAX_TITLE ? `Use at most ${MAX_TITLE} characters.` : null;
}

export const sessionName = (title: string | null): string => title ?? "Untitled session";

/** The limits a session runs under: not its own (a session has no settings layer), the effective values of its type, shown read-only. */
export const LIMIT_KEYS: readonly (readonly [label: string, key: string])[] = [
  ["Max steps", "agent.budget.maxSteps"],
  ["Max seconds", "agent.budget.maxSeconds"],
  ["Max tokens", "agent.budget.maxTotalTokens"],
  ["Max cost (USD)", "agent.budget.maxCostUsd"],
];

/** A limit as read: a number, or "No limit" when no layer sets it. */
export const limitText = (value: unknown): string => (typeof value === "number" || typeof value === "string" ? String(value) : "No limit");
