import type * as Trace from "@agent-harness/plugin-trace";

/** Narrow host-owned capability over the trace plugin's session trace builder. */
export type HostTrace = {
  readonly buildSessionTrace: typeof Trace.buildSessionTrace;
};
