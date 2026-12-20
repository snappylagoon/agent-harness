import { ComputerAccessProfileMode, newId } from "@agent-harness/core";
import type { Init } from "./Init";

export type ComputerProfileRecord = {
  id: string;
  name: string;
  description: string;
  mode: ComputerAccessProfileMode;
  patterns: readonly string[];
  createdAt: Date | null;
  updatedAt: Date | null;
};

export function newComputerProfile(init: Init<ComputerProfileRecord, "id" | "name">): ComputerProfileRecord {
  return { description: "", mode: ComputerAccessProfileMode.DenyList, patterns: [], createdAt: null, updatedAt: null, ...init, id: init.id ?? newId() };
}
