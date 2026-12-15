import { describe, expect, test } from "bun:test";

import type { CatalogueRow, ModelCatalogue } from "@agent-harness/app/features/models/Catalogue";
import { priceText, rowDetail, stateText } from "@agent-harness/app/features/models/RowDetail";

// What the read-only view of a catalogue row says.

const row = (over: Partial<CatalogueRow> & { fields?: Record<string, unknown> }): CatalogueRow => ({ id: "x", fields: {}, origin: "user", enabled: true, hidden: false, refused: null, inherited: {}, ...over }) as CatalogueRow;
const catalogue = { labs: [], models: [], providers: [], links: [] } as unknown as ModelCatalogue;

describe("the view of a row", () => {
  test.each([
    ["per token to per million", { pricing: { prompt: "0.000003", completion: "0.000015" } }, "Input 3, Output 15"],
    ["a cache price", { pricing: { input_cache_read: "0.0000003" } }, "Cache read 0.3"],
    ["no price", {}, ""],
  ])("price text: %s", (_name, fields, text) => {
    expect(priceText(row({ fields }))).toBe(text);
  });

  test.each([
    ["enabled", {}, "enabled"],
    ["off", { enabled: false }, "off"],
    ["hidden", { hidden: true }, "hidden"],
    ["refused", { refused: "bad window" }, "enabled, refused: bad window"],
  ])("state text: %s", (_name, over, text) => {
    expect(stateText(row(over))).toBe(text);
  });

  test("a provider's credential is reported as set, never shown", () => {
    const detail = rowDetail(catalogue, "provider", row({ id: "p", fields: { protocol: "ollama", credential_ref: "secret:env:TOKEN" } }));
    expect(detail.fields.find((one) => one.label === "Credential")?.value).toBe("Set (a reference, never the value)");
    expect(detail.fields.map((one) => String(one.value)).join("|")).not.toContain("secret:env:TOKEN");
  });
});
