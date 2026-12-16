/** How fresh a task folder status is: `live` was just read, `cached` is the last value because git was busy. */
export const StatusFreshness = { Live: "live", Cached: "cached" } as const;
export type StatusFreshness = (typeof StatusFreshness)[keyof typeof StatusFreshness];
export const STATUS_FRESHNESSES = Object.values(StatusFreshness) as [StatusFreshness, ...StatusFreshness[]];
