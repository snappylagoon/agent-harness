import { ModelCatalogueErrorCode } from "@agent-harness/core";
import { applyOps, CatalogueError, flatRows, readRows, testConnection } from "@agent-harness/plugin-models";
import type { CatalogueKind, CatalogueOp, CatalogueRow, CatalogueRows, ConnectionTestResult } from "@agent-harness/plugin-models";
import type { ModelsFiles } from "@agent-harness/plugin-models/ModelsFiles";
import { SessionRefused } from "@agent-harness/sessions/services";

import type { IHost } from "../Host";


export type ModelCatalogueView = CatalogueRows;
export type ModelCatalogueRowView = CatalogueRow;
export type ModelCatalogueTestView = ConnectionTestResult;

function filesOf(host: IHost): ModelsFiles {
  const files = host.kernel.root.get("modelsFiles" as never) as ModelsFiles | undefined;
  if (files === undefined || files.userPath === null) {
    throw new SessionRefused(ModelCatalogueErrorCode.NotConfigured, "this host keeps no user layer of the model catalogue: start it with a models user file (AGENT_HARNESS_MODELS_USER)");
  }
  return files;
}

async function refused<T>(run: () => T | Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof CatalogueError) {
      throw new SessionRefused(error.code, error.message);
    }
    throw error;
  }
}

export function modelCatalogueRead(host: IHost, input: { readonly kind?: CatalogueKind | undefined; readonly id?: string | undefined }): Promise<ModelCatalogueView> {
  return refused(() => readRows(filesOf(host), input));
}

export function modelCatalogueApply(host: IHost, input: { readonly ops: readonly CatalogueOp[] }): Promise<{ readonly rows: readonly ModelCatalogueRowView[] }> {
  return refused(() => ({ rows: flatRows(applyOps(filesOf(host), input.ops)) }));
}

export function modelCatalogueTest(host: IHost, input: { readonly provider?: string | undefined; readonly link?: string | undefined }): Promise<ModelCatalogueTestView> {
  return refused(() => testConnection(filesOf(host), input));
}
