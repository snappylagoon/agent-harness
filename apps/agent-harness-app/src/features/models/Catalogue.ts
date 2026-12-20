import type { MethodResult } from "@agent-harness/client-sdk";

import { matchesSearch } from "../settings/Collection";
import { getAt } from "./Fields";
import type { Dict } from "./Fields";


export type ModelCatalogue = MethodResult<"model_catalogue.read">;
export type CatalogueRow = ModelCatalogue["models"][number];

export const KIND = { Model: "model", Provider: "provider", Link: "link", Lab: "lab" } as const;
export type RowKind = (typeof KIND)[keyof typeof KIND];

export const fieldsOf = (row: CatalogueRow | null | undefined): Dict => (row?.fields ?? {}) as Dict;

const text = (value: unknown): string => (typeof value === "string" ? value : "");

export const labOf = (modelId: string): string => modelId.split("/", 1)[0] ?? "";

export const providerOfLink = (address: string): string => address.split(":", 1)[0] ?? "";
export const wireIdOf = (address: string): string => address.slice(address.indexOf(":") + 1);

export const nameOf = (row: CatalogueRow): string => text(fieldsOf(row)["name"]) || row.id;

export const modelOfLink = (catalogue: ModelCatalogue, link: CatalogueRow): CatalogueRow | undefined => {
  const id = text(fieldsOf(link)["model"]);
  return id === "" ? undefined : catalogue.models.find((one) => one.id === id);
};

export const linkModelId = (catalogue: ModelCatalogue, link: CatalogueRow): string => modelOfLink(catalogue, link)?.id ?? wireIdOf(link.id);

export const linksOfProvider = (catalogue: ModelCatalogue, providerId: string): CatalogueRow[] => catalogue.links.filter((one) => providerOfLink(one.id) === providerId);

export const servedBy = (catalogue: ModelCatalogue, modelId: string): number => new Set(catalogue.links.filter((one) => text(fieldsOf(one)["model"]) === modelId).map((one) => providerOfLink(one.id))).size;

const modalityNames = (value: unknown): string[] => (Array.isArray(value) ? value.map((one) => (typeof one === "string" ? one : text((one as Dict)["type"]))).filter((one) => one !== "") : []);

export const modalitiesOf = (row: CatalogueRow): string => modalityNames(getAt(fieldsOf(row), ["architecture", "input_modalities"])).join(", ");

export function windowText(tokens: unknown): string {
  if (typeof tokens !== "number") {
    return "";
  }
  if (tokens >= 1_000_000 && tokens % 100_000 === 0) {
    return `${tokens / 1_000_000}M`;
  }
  return tokens >= 1000 ? `${Math.round(tokens / 1000)}k` : String(tokens);
}

export const windowOf = (row: CatalogueRow): string => windowText(fieldsOf(row)["context_length"]);

export type LabGroup = { readonly id: string; readonly name: string; readonly models: readonly CatalogueRow[] };

export function groupByLab(catalogue: ModelCatalogue, search: string): LabGroup[] {
  const shown = catalogue.models.filter((row) => matchesSearch(search, row.id, nameOf(row), modalitiesOf(row)));
  const known = catalogue.labs.map((lab) => ({ id: lab.id, name: nameOf(lab) }));
  const unknown = [...new Set(shown.map((row) => labOf(row.id)))].filter((id) => !known.some((lab) => lab.id === id)).map((id) => ({ id, name: id }));
  return [...known, ...unknown].map((lab) => ({ ...lab, models: shown.filter((row) => labOf(row.id) === lab.id) })).filter((group) => group.models.length > 0);
}

export const originBadge = (row: CatalogueRow): string | null => (row.origin === "patched" ? "Patched" : row.origin === "user" ? "Yours" : null);

export function connectionText(row: CatalogueRow): string {
  const connection = fieldsOf(row)["connection"] as Dict | undefined;
  return text(connection?.["region"]) || text(connection?.["base_url"]) || "";
}

export const isEnabled = (row: CatalogueRow): boolean => row.enabled && !row.hidden;
