export const MilestoneState = { Open: "open", Closed: "closed" } as const;
export type MilestoneState = (typeof MilestoneState)[keyof typeof MilestoneState];
