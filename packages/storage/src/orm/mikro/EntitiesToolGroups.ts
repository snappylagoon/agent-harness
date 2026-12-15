/**
 * The mikro adapter's schema, part: the custom tool groups (docs/TOOL_GROUPS.md). Same rules as `EntitiesCore.ts`: one `EntitySchema`
 * per table, property for property the record's fields. Host-wide, so no tenant. The members are one JSON array: a group is
 * always read and written whole.
 */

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

/** This group's entities, in the order `createSchema` may make them. */
export const TOOL_GROUPS_ENTITIES: readonly EntitySchema<any>[] = [ToolGroupEntity];

/** A record's fields, from its `newX` factory, with the entity that stores it. */
export const TOOL_GROUPS_ENTITY_OF_RECORD: Readonly<Record<string, RecordEntity>> = {
  ToolGroup: { entity: ToolGroupEntity, fields: Object.keys(newToolGroup({ id: "g", name: "n" })) },
};
