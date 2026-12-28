import type * as Export from "@agent-harness/plugin-agents/Export";
import type * as Resolve from "@agent-harness/plugin-agents/Resolve";
import type * as Write from "@agent-harness/plugin-agents/Write";

/** Narrow host-owned capability over the agents plugin's export, resolve and write operations. */
export type HostAgents = {
  readonly exportAgent: typeof Export.exportAgent;
  readonly exportSkill: typeof Export.exportSkill;
  readonly fileSuffix: typeof Resolve.AGENT_FILE_SUFFIX;
  readonly keyOf: typeof Resolve.agentKeyOf;
  readonly keyOfEntry: typeof Resolve.agentKeyOfEntry;
  readonly snapshot: typeof Resolve.agentSnapshot;
  readonly write: typeof Write.writeAgent;
  readonly writeFailure: typeof Write.AgentWriteFailure;
  readonly writeErrorOf: (error: unknown) => {
    readonly failure: typeof Write.AgentWriteFailure[keyof typeof Write.AgentWriteFailure];
    readonly message: string;
    readonly errors: ConstructorParameters<typeof Write.AgentWriteError>[2];
  } | null;
};
