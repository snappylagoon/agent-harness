
import type { EntitySchema } from "@mikro-orm/core";

import { newComputerProfile } from "@agent-harness/sessions";
import { type RecordEntity, epoch, table, text } from "./Columns";
import { TagsJson } from "./Types";

export const ComputerProfileEntity: EntitySchema<any> = table(
  "ComputerProfile",
  "computer_profiles",
  {
    id: text("id", { primary: true }),
    name: text("name"),
    description: text("description"),
    mode: text("mode"),
    patterns: { type: TagsJson, fieldName: "patterns" },
    createdAt: epoch("created_at"),
    updatedAt: epoch("updated_at"),
  },
  { uniques: [{ name: "uq_computer_profiles_name", properties: ["name"] }] },
);

export const COMPUTER_PROFILES_ENTITIES: readonly EntitySchema<any>[] = [ComputerProfileEntity];

export const COMPUTER_PROFILES_ENTITY_OF_RECORD: Readonly<Record<string, RecordEntity>> = {
  ComputerProfile: { entity: ComputerProfileEntity, fields: Object.keys(newComputerProfile({ id: "p", name: "n" })) },
};
