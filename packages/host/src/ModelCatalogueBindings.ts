import { CatalogueError, applyOps, flatRows, readRows, testConnection } from "@agent-harness/plugin-models";

import type { HostModelCatalogue } from "./HostModelCatalogue";

/** The host composition root wiring the concrete models plugin catalogue into HostModelCatalogue. */
export const hostModelCatalogue = {
  read: (files, filter) => readRows(files, filter),
  apply: (files, ops) => flatRows(applyOps(files, ops)),
  test: (files, input) => testConnection(files, input),
  refusalOf: (error) => (error instanceof CatalogueError ? { code: error.code, message: error.message } : null),
} satisfies HostModelCatalogue;
