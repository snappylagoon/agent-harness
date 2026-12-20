import { PLUGIN_TABLE_NAME_MAX_BYTES, PLUGIN_TABLE_PREFIX, PLUGIN_TABLE_SEPARATOR } from "./Names";

export const PLUGIN_DATA_NAME = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;

export function isValidCollectionName(name: string): boolean {
  return PLUGIN_DATA_NAME.test(name);
}
export function isValidPluginName(name: string): boolean {
  return PLUGIN_DATA_NAME.test(name);
}

export function pluginTableName(plugin: string, collection: string): string {
  return `${PLUGIN_TABLE_PREFIX}${plugin.replaceAll("-", "_")}${PLUGIN_TABLE_SEPARATOR}${collection.replaceAll("-", "_")}`;
}

export type TableNameCheck = { readonly ok: true; readonly table: string } | { readonly ok: false; readonly message: string };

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
