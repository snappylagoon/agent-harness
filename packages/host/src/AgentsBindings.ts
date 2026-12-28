import { exportAgent, exportSkill } from "@agent-harness/plugin-agents/Export";
import { AGENT_FILE_SUFFIX, agentKeyOf, agentKeyOfEntry, agentSnapshot } from "@agent-harness/plugin-agents/Resolve";
import { AgentWriteError, AgentWriteFailure, writeAgent } from "@agent-harness/plugin-agents/Write";

import type { HostAgents } from "./HostAgents";

/** The host composition root wiring the concrete agents plugin operations into HostAgents. */
export const hostAgents = {
  exportAgent,
  exportSkill,
  fileSuffix: AGENT_FILE_SUFFIX,
  keyOf: agentKeyOf,
  keyOfEntry: agentKeyOfEntry,
  snapshot: agentSnapshot,
  write: writeAgent,
  writeFailure: AgentWriteFailure,
  writeErrorOf: (error) => (error instanceof AgentWriteError
    ? { failure: error.failure, message: error.message, errors: error.errors }
    : null),
} satisfies HostAgents;
