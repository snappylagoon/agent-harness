
export const ARCHIVED_STATE = "closed";
export const LIVE_STATE = "active";

export const isArchived = (row: { readonly state: string }): boolean => row.state === ARCHIVED_STATE;

export const MAX_TITLE = 120;

export function titleProblem(text: string): string | null {
  const title = text.trim();
  if (title === "") {
    return "Give the session a name.";
  }
  return title.length > MAX_TITLE ? `Use at most ${MAX_TITLE} characters.` : null;
}

export const sessionName = (title: string | null): string => title ?? "Untitled session";

export function sessionTabTitle(session: { readonly title: string | null; readonly labels?: Readonly<Record<string, string>> }): string {
  return session.labels?.subagent_name?.trim() || sessionName(session.title);
}

export const LIMIT_KEYS: readonly (readonly [label: string, key: string])[] = [
  ["Max steps", "agent.budget.maxSteps"],
  ["Max seconds", "agent.budget.maxSeconds"],
  ["Max tokens", "agent.budget.maxTotalTokens"],
  ["Max cost (USD)", "agent.budget.maxCostUsd"],
];

export const limitText = (value: unknown): string => (typeof value === "number" || typeof value === "string" ? String(value) : "No limit");
