
import type { EntitySchema } from "@mikro-orm/core";

import { newBrowserProfile } from "@agent-harness/sessions";
import { type RecordEntity, epoch, table, text } from "./Columns";
import { TagsJson } from "./Types";

export const BrowserProfileEntity: EntitySchema<any> = table(
  "BrowserProfile",
  "browser_profiles",
  {
    id: text("id", { primary: true }),
    name: text("name"),
    description: text("description"),
    mode: text("mode"),
    patterns: { type: TagsJson, fieldName: "patterns" },
    createdAt: epoch("created_at"),
    updatedAt: epoch("updated_at"),
  },
  { uniques: [{ name: "uq_browser_profiles_name", properties: ["name"] }] },
);

export const BROWSER_PROFILES_ENTITIES: readonly EntitySchema<any>[] = [BrowserProfileEntity];

export const BROWSER_PROFILES_ENTITY_OF_RECORD: Readonly<Record<string, RecordEntity>> = {
  BrowserProfile: { entity: BrowserProfileEntity, fields: Object.keys(newBrowserProfile({ id: "p", name: "n" })) },
};
