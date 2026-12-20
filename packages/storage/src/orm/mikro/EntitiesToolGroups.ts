
import type { EntitySchema } from "@mikro-orm/core";

import { newToolGroup } from "@agent-harness/sessions";
import { type RecordEntity, epoch, table, text } from "./Columns";
import { TagsJson } from "./Types";

export const ToolGroupEntity: EntitySchema<any> = table(
  "ToolGroup",
  "tool_groups",
  {
    id: text("id", { primary: true }),
    name: text("name"),
    description: text("description"),
    members: { type: TagsJson, fieldName: "members" },
    createdAt: epoch("created_at"),
    updatedAt: epoch("updated_at"),
  },
  { uniques: [{ name: "uq_tool_groups_name", properties: ["name"] }] },
);

export const TOOL_GROUPS_ENTITIES: readonly EntitySchema<any>[] = [ToolGroupEntity];

export const TOOL_GROUPS_ENTITY_OF_RECORD: Readonly<Record<string, RecordEntity>> = {
  ToolGroup: { entity: ToolGroupEntity, fields: Object.keys(newToolGroup({ id: "g", name: "n" })) },
};
