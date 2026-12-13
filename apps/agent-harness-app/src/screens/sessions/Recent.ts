/** How many recent sessions the new-session landing offers. */
export const RECENT_SESSIONS = 7;

/** The sessions with the latest activity first, at most `limit` of them. */
export const recentSessions = <T extends { readonly updatedAt: string }>(rows: readonly T[], limit: number = RECENT_SESSIONS): T[] =>
  [...rows].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)).slice(0, limit);
