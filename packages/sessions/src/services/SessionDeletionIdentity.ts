import { AiErrorCode } from "@agent-harness/core";
import { SessionConflict } from "../Errors";
import { DEFAULT_TENANT } from "../records";
import type { SessionEnv } from "./Support";

// Separate from trace ownership: runtime cleanup also applies to untraced IDs.
const RETIRED = { tenant: DEFAULT_TENANT, plugin: "session-deletion", collection: "retired-ids", scopeKind: "global", scopeId: "" } as const;

export async function sessionIdRetired(env: SessionEnv, id: string): Promise<boolean> {
  return await env.uow.pluginData.get(RETIRED, id.toLowerCase()) !== null;
}

/** Never recycle a deleted ID while delayed runtime owners lack generation fencing. */
export async function retireSessionId(env: SessionEnv, id: string): Promise<void> {
  const row = await env.uow.pluginData.upsert(RETIRED, id.toLowerCase(), { phase: "retained", reason: "runtime_generation_unverified" });
  if (row === null) throw new SessionConflict(AiErrorCode.VersionConflict, "session retirement changed; retry deletion");
}
