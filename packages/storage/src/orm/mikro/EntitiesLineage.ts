
import type { EntitySchema } from "@mikro-orm/core";

import { LineageKind, LineageOrigin } from "@agent-harness/core";
import { newLineage } from "@agent-harness/sessions";
import { type RecordEntity, epoch, json, table, text } from "./Columns";

export const LineageEntity: EntitySchema<any> = table(
  "Lineage",
  "task_lineage",
  {
    id: text("id", { primary: true }),
    tenant: text("tenant"),
    projectId: text("project_id"),
    parentKind: text("parent_kind"),
    parentId: text("parent_id"),
    childKind: text("child_kind"),
    childId: text("child_id"),
    origin: text("origin"),
    createdBy: text("created_by"),
    createdAt: epoch("created_at"),
    checkouts: json("checkouts", { nullable: true }),
  },
  {
    indexes: [
      { name: "ix_task_lineage_project", properties: ["tenant", "projectId"] },
      { name: "ix_task_lineage_child", properties: ["tenant", "childKind", "childId"] },
      { name: "ix_task_lineage_parent", properties: ["tenant", "parentKind", "parentId"] },
    ],
  },
);

export const LINEAGE_ENTITIES: readonly EntitySchema<any>[] = [LineageEntity];

export const LINEAGE_ENTITY_OF_RECORD: Readonly<Record<string, RecordEntity>> = {
  Lineage: {
    entity: LineageEntity,
    fields: Object.keys(newLineage({ tenant: "t", projectId: "p", parentKind: LineageKind.TaskFolder, parentId: "a", childKind: LineageKind.TaskFolder, childId: "b", origin: LineageOrigin.Manual, createdBy: "u" })),
  },
};
