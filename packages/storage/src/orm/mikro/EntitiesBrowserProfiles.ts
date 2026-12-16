/**
 * The mikro adapter's schema, part: the browser access profiles (docs/BROWSER_PROFILES.md). Same rules as `EntitiesCore.ts`: one `EntitySchema`
 * per table, property for property the record's fields. Host-wide, so no tenant. The patterns are one JSON array: a profile is
 * always read and written whole.
 */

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

/** These profiles' entities, in the order `createSchema` may make them. */
export const BROWSER_PROFILES_ENTITIES: readonly EntitySchema<any>[] = [BrowserProfileEntity];

/** A record's fields, from its `newX` factory, with the entity that stores it. */
export const BROWSER_PROFILES_ENTITY_OF_RECORD: Readonly<Record<string, RecordEntity>> = {
  BrowserProfile: { entity: BrowserProfileEntity, fields: Object.keys(newBrowserProfile({ id: "p", name: "n" })) },
};
