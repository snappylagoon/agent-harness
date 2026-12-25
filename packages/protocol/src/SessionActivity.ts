export const SessionActivity = { Turn: "turn", Background: "background" } as const;
export type SessionActivity = (typeof SessionActivity)[keyof typeof SessionActivity];
