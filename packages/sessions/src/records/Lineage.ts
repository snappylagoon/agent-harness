import { newId } from "@agent-harness/core";
import type { LineageKind, LineageOrigin } from "@agent-harness/core";
import type { Init } from "./Init";

/**
 * One lineage row (`task_lineage`): a parent made a child. A task folder id is `<project id>/<name>`, a session id is the session
 * id. The parent need not exist, now or later: history stays when it is removed, so there is no foreign key.
 */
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
