export const RECENT_SESSIONS = 3;

export const recentSessions = <T extends { readonly updatedAt: string }>(rows: readonly T[], limit: number = RECENT_SESSIONS): T[] =>
  [...rows].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)).slice(0, limit);
