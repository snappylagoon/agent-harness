import type * as Models from "@agent-harness/plugin-models";
import type { ModelsFiles } from "@agent-harness/plugin-models/ModelsFiles";

export type HostModelCatalogueFilter = Parameters<typeof Models.readRows>[1];
export type HostModelCatalogueRead = ReturnType<typeof Models.readRows>;
export type HostModelCatalogueOp = Parameters<typeof Models.applyOps>[1][number];
export type HostModelCatalogueRow = ReturnType<typeof Models.flatRows>[number];
export type HostModelCatalogueTestInput = Parameters<typeof Models.testConnection>[1];
export type HostModelCatalogueTestResult = Awaited<ReturnType<typeof Models.testConnection>>;

/** Narrow host-owned capability over the models plugin's catalogue editing and connection test. */
export type HostModelCatalogue = {
  readonly read: (files: ModelsFiles, filter: HostModelCatalogueFilter) => HostModelCatalogueRead;
  readonly apply: (files: ModelsFiles, ops: readonly HostModelCatalogueOp[]) => readonly HostModelCatalogueRow[];
  readonly test: (files: ModelsFiles, input: HostModelCatalogueTestInput) => Promise<HostModelCatalogueTestResult>;
  readonly refusalOf: (error: unknown) => { readonly code: string; readonly message: string } | null;
};
