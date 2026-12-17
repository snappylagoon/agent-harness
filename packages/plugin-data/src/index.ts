export { default as data } from "./Data";
export { DataService, dataOf, manifestChecksum } from "./DataService";
export type { IDataOptions, PluginCollectionSummary } from "./DataService";
export { PluginCollection, PLUGIN_DATA_BATCH_MAX, PLUGIN_DATA_LIST_MAX } from "./PluginCollection";
export type { PluginBatchOp, PluginListOptions, PluginListPage, PluginScope, PluginUpdateOptions, PluginWriteOptions } from "./PluginCollection";
export { WriteRate, checkSize, effectiveLimits, quotaError, recordBytes } from "./Budget";
export type { BudgetLimits, BudgetRefusal, BudgetUsage } from "./Budget";
