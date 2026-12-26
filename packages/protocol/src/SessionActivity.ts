/** Nodes shared by the live chat and the session activity snapshot. */
export const isFinishingNode = (node: string): boolean => node === "exit_guard" || node === "afterwards";

export const SessionActivity = { Turn: "turn", Background: "background" } as const;
export type SessionActivity = (typeof SessionActivity)[keyof typeof SessionActivity];
