import { z } from "zod";

import { PluginMigrationStepSchema } from "./Ddl";
import { PLUGIN_DATA_DEFAULT_SCOPE, PluginDataApi, PluginDataFieldType, PluginDataTier, PluginDataVectorMetric } from "./Names";

const values = <T extends Record<string, string>>(o: T) => Object.values(o) as [T[keyof T], ...T[keyof T][]];

export const PluginDataFieldSchema = z.object({
  type: z.enum(values(PluginDataFieldType)),
  index: z.boolean().optional(),
  unique: z.boolean().optional(),
  secret: z.boolean().optional(),
});
export type PluginDataField = z.infer<typeof PluginDataFieldSchema>;

export const PluginDataVectorSchema = z.object({
  field: z.string().min(1),
  from: z.string().min(1),
  model: z.string().min(1),
  dimension: z.number().int().positive(),
  metric: z.enum(values(PluginDataVectorMetric)),
});
export type PluginDataVector = z.infer<typeof PluginDataVectorSchema>;

export const PluginDataFileSchema = z.object({
  max_size: z.number().int().positive().optional(),
  mime_types: z.array(z.string().min(1)).optional(),
  multiple: z.boolean().optional(),
  private: z.boolean().optional(),
});
export type PluginDataFile = z.infer<typeof PluginDataFileSchema>;

export const PluginDataLimitsSchema = z.object({
  max_rows: z.number().int().positive().optional(),
  max_bytes: z.number().int().positive().optional(),
});
export type PluginDataLimits = z.infer<typeof PluginDataLimitsSchema>;

export const PluginCollectionManifestSchema = z.object({
  name: z.string().min(1),
  tier: z.enum(values(PluginDataTier)).default(PluginDataTier.Document),
  scopes: z.array(z.string().min(1)).min(1).default([PLUGIN_DATA_DEFAULT_SCOPE]),
  schema_version: z.number().int().positive(),
  schema: z.record(z.string(), z.unknown()),
  fields: z.record(z.string(), PluginDataFieldSchema).optional(),
  vector: PluginDataVectorSchema.optional(),
  file: PluginDataFileSchema.optional(),
  limits: PluginDataLimitsSchema.optional(),
  /** Table tier: the ordered schema changes that are not add-only (drop or rename a field). */
  migrations: z.array(PluginMigrationStepSchema).optional(),
  api: z.enum(values(PluginDataApi)).default(PluginDataApi.None),
});
export type PluginCollectionManifest = z.infer<typeof PluginCollectionManifestSchema>;
