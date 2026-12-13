import { hashParam } from "../../lib/Hash";
import { VIEW_PARAM } from "../operations/View";

// The three views of the Models tab: the address keeps the chosen one (`/settings?tab=models&view=providers`), the way the Sessions page keeps its view.

export const ModelsView = { Models: "models", Providers: "providers", ProviderModels: "provider_models" } as const;
export type ModelsView = (typeof ModelsView)[keyof typeof ModelsView];
export const MODELS_VIEWS: readonly ModelsView[] = Object.values(ModelsView);

export const MODELS_VIEW_LABEL: Readonly<Record<ModelsView, string>> = { [ModelsView.Models]: "Models", [ModelsView.Providers]: "Providers", [ModelsView.ProviderModels]: "Provider models" };

/** The view an address names (its query's `view`); anything else is the Models view. */
export function modelsViewFromAddress(address: string | null | undefined): ModelsView {
  const value = address === null || address === undefined ? null : hashParam(VIEW_PARAM, address.includes("?") ? address : `?${address.replace(/^\?/, "")}`);
  return MODELS_VIEWS.find((view) => view === value) ?? ModelsView.Models;
}

/** The address with its `view` set (the Models view leaves it out), every other parameter kept. */
export function withModelsView(address: string, view: ModelsView): string {
  const at = address.indexOf("?");
  const path = at === -1 ? address : address.slice(0, at);
  const query = new URLSearchParams(at === -1 ? "" : address.slice(at + 1));
  if (view === ModelsView.Models) {
    query.delete(VIEW_PARAM);
  } else {
    query.set(VIEW_PARAM, view);
  }
  const text = query.toString();
  return text === "" ? path : `${path}?${text}`;
}
