export const ModelCatalogueErrorCode = {
  Invalid: "model_invalid",
  NotConfigured: "models_not_configured",
} as const;
export type ModelCatalogueErrorCode = (typeof ModelCatalogueErrorCode)[keyof typeof ModelCatalogueErrorCode];
