export const StatusFreshness = { Live: "live", Cached: "cached" } as const;
export type StatusFreshness = (typeof StatusFreshness)[keyof typeof StatusFreshness];
export const STATUS_FRESHNESSES = Object.values(StatusFreshness) as [StatusFreshness, ...StatusFreshness[]];
