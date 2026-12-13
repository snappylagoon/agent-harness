import { z } from "zod";

import { defineMethod, methodsOf } from "../Method";
import { Scope } from "../Scopes";
import { HARNESS_PREFIX } from "../wire/Prefixes";
import { ModelCatalogue, ModelCatalogueKind, ModelCatalogueOp, ModelCatalogueRow, ModelCatalogueTestResult } from "../wire/Views";

const id = z.string().min(1);

/**
 * The model catalogue's three lists (models, providers, links) and the labs, read and edited through the user layer
 * (`models.user.yaml`, docs/MODELS.md). Apart from `models.*`, which lists what can be called now.
 */
export const modelCatalogue = methodsOf([
  defineMethod({
    method: "model_catalogue.read",
    transport: "rest",
    rest: { verb: "GET", route: `${HARNESS_PREFIX}/model_catalogue`, status: 200 },
    summary: "The catalogue's labs, models, providers and links with the merged fields, where each row comes from, whether it is hidden or enabled, and why a row is refused; a link also says which layer gave each field",
    params: z.strictObject({
      kind: ModelCatalogueKind.optional().meta({ description: "Only the rows of this kind" }),
      id: id.optional().meta({ description: "Only this row (with `kind`)" }),
    }),
    result: ModelCatalogue,
    errors: ["models_not_configured"],
    scope: Scope.ConfigAdmin,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "model_catalogue.apply",
    transport: "rest",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/model_catalogue/apply`, status: 200 },
    summary: "Edit the catalogue's user layer: upsert, unset, hide or reset rows, all or none; answers the rows touched",
    params: z.strictObject({ ops: z.array(ModelCatalogueOp).min(1) }),
    result: z.object({ rows: z.array(ModelCatalogueRow) }),
    errors: ["model_invalid", "models_not_configured"],
    scope: Scope.ConfigAdmin,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: false,
  }),
  defineMethod({
    method: "model_catalogue.test",
    transport: "rest",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/model_catalogue/test`, status: 200 },
    summary: "Test a provider's or a link's connection (reachable, credentials, the model is installed or listed): no model call, no tokens",
    params: z.strictObject({ provider: id.optional(), link: id.optional() }),
    result: ModelCatalogueTestResult,
    errors: ["model_invalid", "models_not_configured"],
    scope: Scope.ConfigAdmin,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
]);
