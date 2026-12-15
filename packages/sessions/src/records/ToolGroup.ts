import { newId } from "@agent-harness/core";
import type { Init } from "./Init";

/**
 * A custom tool group (docs/TOOL_GROUPS.md): a name, a description and members, each a tool name or an fnmatch pattern over tool
 * names, resolved against the live registry every time. Host-wide: no tenant, no project. The derived groups are not rows: the host
 * builds them from the registry.
 */
export type ToolGroupRecord = {
  /** A slug of the name (`toolGroupSlug`); never a derived prefix. */
  id: string;
  /** Unique, compared as written. */
  name: string;
  description: string;
  members: readonly string[];
  createdAt: Date | null;
  updatedAt: Date | null;
};

export function newToolGroup(init: Init<ToolGroupRecord, "id" | "name">): ToolGroupRecord {
  return { description: "", members: [], createdAt: null, updatedAt: null, ...init, id: init.id ?? newId() };
}
