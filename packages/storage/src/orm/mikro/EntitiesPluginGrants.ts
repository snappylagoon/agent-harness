/** The mikro adapter's schema, part: plugin capability grants (`plugin_grants`). One row per (tenant, plugin, bundle hash, capability); a new bundle hash has no rows, so a changed plugin is asked again. Written only by `repositories/PluginGrants.ts`. */

import type { EntitySchema } from "@mikro-orm/core";

import { epoch, nullableText, table, text } from "./Columns";

export const PluginGrantEntity: EntitySchema<any> = table("PluginGrant", "plugin_grants", {
  tenant: text("tenant", { primary: true }),
  pluginId: text("plugin_id", { primary: true }),
  bundleHash: text("bundle_hash", { primary: true }),
  capability: text("capability", { primary: true }),
  // requested | granted | denied | revoked | expired (the host's GrantStatus)
  state: text("state"),
  // the id of the open request: a write that names another id is stale
  requestId: nullableText("request_id"),
  grantedBy: nullableText("granted_by"),
  grantedAt: epoch("granted_at"),
  expiresAt: epoch("expires_at"),
  updatedAt: epoch("updated_at", { nullable: false }),
  // the hash of the plugin text shown with the grant
  textHash: nullableText("text_hash"),
});

/** This group's entities, in the order `createSchema` may make them. */
export const PLUGIN_GRANTS_ENTITIES: readonly EntitySchema<any>[] = [PluginGrantEntity];
