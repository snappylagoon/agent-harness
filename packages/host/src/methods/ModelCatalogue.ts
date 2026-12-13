import { ModelCatalogueErrorCode } from "@agent-harness/core";
import { applyOps, CatalogueError, flatRows, readRows, testConnection } from "@agent-harness/plugin-models";
import type { CatalogueKind, CatalogueOp, CatalogueRow, CatalogueRows, ConnectionTestResult } from "@agent-harness/plugin-models";
import type { ModelsFiles } from "@agent-harness/plugin-models/ModelsFiles";
import { SessionRefused } from "@agent-harness/sessions/services";

import type { IHost } from "../Host";

/**
 * The host's methods for the model catalogue's user layer (`model_catalogue.read`, `.apply`, `.test`; docs/MODELS.md, docs/specs/MODELS_EDITING_PLAN.md): thin
 * wrappers over `plugin-models` (`CatalogueEdit.ts`, `ConnectionTest.ts`), which the agent's `model_*` tools share, so the app and the agent judge an edit by
 * the same parser. An apply re-reads the files at once (`modelsFiles`), so `models.list` shows it with no watcher.
 */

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

/** A catalogue refusal as the host's: `model_invalid` or `models_not_configured`, the message naming each row. */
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

/** `model_catalogue.read`: the labs, models, providers and links with the merged fields, origin, hidden, enabled, refused and (links) provenance; disabled and broken rows included. */
export function modelCatalogueRead(host: IHost, input: { readonly kind?: CatalogueKind | undefined; readonly id?: string | undefined }): Promise<ModelCatalogueView> {
  return refused(() => readRows(filesOf(host), input));
}

/** `model_catalogue.apply`: all or none; a refused row is `model_invalid` and nothing is written. Answers the rows touched. */
export function modelCatalogueApply(host: IHost, input: { readonly ops: readonly CatalogueOp[] }): Promise<{ readonly rows: readonly ModelCatalogueRowView[] }> {
  return refused(() => ({ rows: flatRows(applyOps(filesOf(host), input.ops)) }));
}

/** `model_catalogue.test`: the connection of a provider or a link; no model is called. */
export function modelCatalogueTest(host: IHost, input: { readonly provider?: string | undefined; readonly link?: string | undefined }): Promise<ModelCatalogueTestView> {
  return refused(() => testConnection(filesOf(host), input));
}
