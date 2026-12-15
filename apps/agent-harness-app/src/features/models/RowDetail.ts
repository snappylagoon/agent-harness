import type { DetailBlock, DetailField } from "../inspect/DetailDialog";
import { KIND, connectionText, fieldsOf, labOf, linksOfProvider, modelOfLink, modalitiesOf, nameOf, providerOfLink, servedBy, windowOf } from "./Catalogue";
import type { CatalogueRow, ModelCatalogue, RowKind } from "./Catalogue";
import { getAt } from "./Fields";
import { perTokenToPerMillion } from "./Price";
import { toYaml } from "./Yaml";

// What the read-only view of a catalogue row says (a model, a provider or a provider model): plain label/value fields and the YAML of the row. A credential or a key is
// reported as set or not, never shown: the catalogue holds references, and the view stays safe to screenshot.

const PRICES: readonly (readonly [string, string])[] = [["pricing.prompt", "Input"], ["pricing.completion", "Output"], ["pricing.input_cache_read", "Cache read"], ["pricing.input_cache_write", "Cache write"]];

const present = (value: unknown): boolean => typeof value === "string" ? value !== "" : value !== undefined && value !== null;

/** The prices of a row per million tokens, as one line; empty when it has none. */
export function priceText(row: CatalogueRow): string {
  const fields = fieldsOf(row);
  const parts = PRICES.flatMap(([path, label]) => {
    const raw = getAt(fields, path.split("."));
    const shown = typeof raw === "string" ? perTokenToPerMillion(raw) : null;
    return shown === null ? [] : [`${label} ${shown}`];
  });
  return parts.join(", ");
}

/** The states of a row as words: enabled or off, hidden, refused (with why), and whether it inherits from other rows. */
export function stateText(row: CatalogueRow): string {
  const inherits = Object.keys((row.inherited ?? {}) as Record<string, unknown>).length > 0;
  return [row.hidden ? "hidden" : row.enabled ? "enabled" : "off", row.refused === null ? null : `refused: ${row.refused}`, inherits ? "inherits fields" : null].filter((one): one is string => one !== null).join(", ");
}

export type RowDetail = { readonly title: string; readonly fields: readonly DetailField[]; readonly blocks: readonly DetailBlock[] };

export function rowDetail(catalogue: ModelCatalogue, kind: RowKind, row: CatalogueRow): RowDetail {
  const fields = fieldsOf(row);
  const prices = priceText(row);
  const base: DetailField[] = [
    { label: "Id", value: row.id, mono: true, copy: true, wide: true },
    { label: "Origin", value: row.origin },
    { label: "State", value: stateText(row) },
  ];
  const specific: DetailField[] =
    kind === KIND.Model
      ? [
          { label: "Name", value: nameOf(row) },
          { label: "Lab", value: labOf(row.id) },
          { label: "Context window", value: windowOf(row) === "" ? "Not set" : `${windowOf(row)} tokens` },
          { label: "Capabilities", value: modalitiesOf(row) === "" ? "Not set" : `in: ${modalitiesOf(row)}` },
          { label: "Pricing per million tokens", value: prices === "" ? "No price" : prices },
          { label: "Served by", value: `${servedBy(catalogue, row.id)} providers` },
        ]
      : kind === KIND.Provider
        ? [
            { label: "Protocol", value: String(fields["protocol"] ?? "") || "Not set" },
            { label: "Connection", value: connectionText(row) || "Not set" },
            { label: "Credential", value: present(fields["credential_ref"]) ? "Set (a reference, never the value)" : "Not set" },
            { label: "Provider models", value: String(linksOfProvider(catalogue, row.id).length) },
          ]
        : [
            { label: "Provider", value: providerOfLink(row.id) },
            { label: "Model", value: modelOfLink(catalogue, row) === undefined ? "None (complete on its own)" : nameOf(modelOfLink(catalogue, row)!) },
            { label: "Key", value: present(fields["key"]) ? "Set" : "Not set" },
            { label: "Context window", value: windowOf(row) === "" ? "Inherited" : `${windowOf(row)} tokens` },
            { label: "Pricing per million tokens", value: prices === "" ? "Inherited" : prices },
          ];
  return { title: kind === KIND.Provider ? row.id : nameOf(row), fields: [...base, ...specific], blocks: [{ label: "YAML of this row", text: toYaml(fields), language: "yaml" }] };
}
