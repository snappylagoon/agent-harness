import { ComputerAccessProfileMode, newId } from "@agent-harness/core";
import type { Init } from "./Init";

/**
 * A computer access profile (docs/COMPUTER.md): a name, a description and window patterns, read as an allow list or a deny
 * list. Host-wide: no tenant, no project. Never shown to the model: only the host applies it.
 */
export type ComputerProfileRecord = {
  /** A slug of the name (`computerProfileSlug`). */
  id: string;
  /** Unique, compared as written. */
  name: string;
  description: string;
  /** `allow_list` or `deny_list`. */
  mode: ComputerAccessProfileMode;
  /** Cleaned by the protocol's `parseComputerProfilePatterns`: `process:<file name>` or `title:<glob>`, lowercase. */
  patterns: readonly string[];
  createdAt: Date | null;
  updatedAt: Date | null;
};

export function newComputerProfile(init: Init<ComputerProfileRecord, "id" | "name">): ComputerProfileRecord {
  return { description: "", mode: ComputerAccessProfileMode.DenyList, patterns: [], createdAt: null, updatedAt: null, ...init, id: init.id ?? newId() };
}
