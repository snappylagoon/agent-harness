import { newId } from "@agent-harness/core";
import type { Init } from "./Init";

export type ToolGroupRecord = {
  id: string;
  name: string;
  description: string;
  members: readonly string[];
  createdAt: Date | null;
  updatedAt: Date | null;
};

export function newToolGroup(init: Init<ToolGroupRecord, "id" | "name">): ToolGroupRecord {
  return { description: "", members: [], createdAt: null, updatedAt: null, ...init, id: init.id ?? newId() };
}
