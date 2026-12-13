/**
 * What a request to read, change or test the model catalogue is refused with (docs/MODELS.md, docs/specs/MODELS_EDITING_PLAN.md). The host, the
 * agent tools and the protocol share these words, so they are spelled once here. Each is a row of the protocol's error table
 * (`packages/protocol/src/wire/Errors.ts`).
 */
export const ModelCatalogueErrorCode = {
  /** A row of an edit does not fit the catalogue (an unknown field, a bad value, a key typed in place of a reference): nothing was written; the detail names each row. */
  Invalid: "model_invalid",
  /** The host keeps no user layer of the catalogue (the `modelsFiles` service is not mounted). */
  NotConfigured: "models_not_configured",
} as const;
export type ModelCatalogueErrorCode = (typeof ModelCatalogueErrorCode)[keyof typeof ModelCatalogueErrorCode];
