import { newId } from "@agent-harness/core";
import type { LineageKind, LineageOrigin } from "@agent-harness/core";
import type { Init } from "./Init";

export type LineageRecord = {
  id: string;
  tenant: string;
  projectId: string;
  parentKind: LineageKind;
  parentId: string;
  childKind: LineageKind;
  childId: string;
  origin: LineageOrigin;
  createdBy: string;
  createdAt: Date | null;
};

export function newLineage(
  init: Init<LineageRecord, "tenant" | "projectId" | "parentKind" | "parentId" | "childKind" | "childId" | "origin" | "createdBy">,
): LineageRecord {
  return { createdAt: null, ...init, id: init.id ?? newId() };
}
