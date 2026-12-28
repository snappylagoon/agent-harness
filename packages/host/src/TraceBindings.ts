import { buildSessionTrace } from "@agent-harness/plugin-trace";

import type { HostTrace } from "./HostTrace";

/** The host composition root wiring the concrete trace plugin builder into HostTrace. */
export const hostTrace = {
  buildSessionTrace,
} satisfies HostTrace;
