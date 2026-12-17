import { PLUGIN_TABLE_NAME_MAX_BYTES, PLUGIN_TABLE_PREFIX, PLUGIN_TABLE_SEPARATOR } from "./Names";

/** Lowercase words joined by single hyphens; starts with a letter. */
export const PLUGIN_DATA_NAME = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;

export function isValidCollectionName(name: string): boolean {
  return PLUGIN_DATA_NAME.test(name);
}
export function isValidPluginName(name: string): boolean {
  return PLUGIN_DATA_NAME.test(name);
}

/**
 * `plg_<plugin>__<collection>`, hyphens mapped to underscores for the SQL identifier.
 * No collision: a valid name has no underscore, so `__` appears once, as the separator, and the split is unique;
 * the map from hyphen to underscore is then one to one inside each part. Two different valid pairs give two different identifiers.
 */
export function pluginTableName(plugin: string, collection: string): string {
  return `${PLUGIN_TABLE_PREFIX}${plugin.replaceAll("-", "_")}${PLUGIN_TABLE_SEPARATOR}${collection.replaceAll("-", "_")}`;
}

export type TableNameCheck = { readonly ok: true; readonly table: string } | { readonly ok: false; readonly message: string };

/** Checks both names and the UTF-8 byte length of the table name (63 bytes). */
export function checkTableName(plugin: string, collection: string): TableNameCheck {
  if (!isValidPluginName(plugin)) {
    return { ok: false, message: `invalid plugin name ${JSON.stringify(plugin)}` };
  }
  if (!isValidCollectionName(collection)) {
    return { ok: false, message: `invalid collection name ${JSON.stringify(collection)}` };
  }
  const table = pluginTableName(plugin, collection);
  const bytes = new TextEncoder().encode(table).length;
  if (bytes > PLUGIN_TABLE_NAME_MAX_BYTES) {
    return { ok: false, message: `table name ${table} is ${bytes} bytes; the limit is ${PLUGIN_TABLE_NAME_MAX_BYTES}` };
  }
  return { ok: true, table };
}
