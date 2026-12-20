
import type { EntitySchema } from "@mikro-orm/core";

import { epoch, nullableText, table, text } from "./Columns";

export const PluginGrantEntity: EntitySchema<any> = table("PluginGrant", "plugin_grants", {
  tenant: text("tenant", { primary: true }),
  pluginId: text("plugin_id", { primary: true }),
  bundleHash: text("bundle_hash", { primary: true }),
  capability: text("capability", { primary: true }),
  state: text("state"),
  requestId: nullableText("request_id"),
  grantedBy: nullableText("granted_by"),
  grantedAt: epoch("granted_at"),
  expiresAt: epoch("expires_at"),
  updatedAt: epoch("updated_at", { nullable: false }),
  textHash: nullableText("text_hash"),
});

export const PLUGIN_GRANTS_ENTITIES: readonly EntitySchema<any>[] = [PluginGrantEntity];
