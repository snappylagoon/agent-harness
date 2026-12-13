/**
 * The loops a host reports on `host.events`, spelled once: the host names its jobs and its failures with these, and the
 * protocol's `host.events` event enumerates them. The first four are the background loops (`HostConfig.loops`); `turn` is a
 * turn the host started detached (`startRegenerate`, `startEdit`), `changes` the change source that feeds the `*.watch` streams.
 */
export const HostLoop = {
  Embedding: "embedding",
  Files: "files",
  Recovery: "recovery",
  Turns: "turns",
  DetachedTurn: "turn",
  Changes: "changes",
} as const;
export type HostLoop = (typeof HostLoop)[keyof typeof HostLoop];

/** The loop names as a tuple, for a schema enum. */
export const HOST_LOOPS = [HostLoop.Embedding, HostLoop.Files, HostLoop.Recovery, HostLoop.Turns, HostLoop.DetachedTurn, HostLoop.Changes] as const;
