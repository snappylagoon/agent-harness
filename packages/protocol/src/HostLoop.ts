export const HostLoop = {
  Embedding: "embedding",
  Files: "files",
  Recovery: "recovery",
  Turns: "turns",
  DetachedTurn: "turn",
  Changes: "changes",
} as const;
export type HostLoop = (typeof HostLoop)[keyof typeof HostLoop];

export const HOST_LOOPS = [HostLoop.Embedding, HostLoop.Files, HostLoop.Recovery, HostLoop.Turns, HostLoop.DetachedTurn, HostLoop.Changes] as const;
