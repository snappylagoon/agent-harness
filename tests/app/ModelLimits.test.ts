import { expect, test } from "bun:test";

import { entryOf, harnessEntries } from "@agent-harness/app/features/chat/Models";
import { catalogueLimits, tokenLimitViews, metadataRefreshView } from "@agent-harness/app/features/models/Limits";
import type { HarnessLimitMetadata, ModelLimits } from "@agent-harness/app/features/models/Limits";
import type { CatalogueRow, ModelCatalogue } from "@agent-harness/app/features/models/Catalogue";

test.each<[string, ModelLimits, string[]]>([
  ["independent exact limits", { contextTokens: 131072, maxPromptTokens: 96000, maxOutputTokens: 32768 }, ["131,072", "96,000", "32,768"]],
  ["context never supplies prompt or output", { contextTokens: 131072 }, ["131,072", "Unknown", "Unknown"]],
  ["missing metadata", {}, ["Unknown", "Unknown", "Unknown"]],
  ["non-text output", { outputModalities: ["embeddings"] }, ["Unknown", "Unknown", "N/A"]],
  ["unknown output modalities", { outputModalities: [] }, ["Unknown", "Unknown", "Unknown"]],
  ["invalid metadata", { contextTokens: -1, maxPromptTokens: 0, maxOutputTokens: 1.5 }, ["Unknown", "Unknown", "Unknown"]],
])("token limit display: %s", (_label, limits, expected) => {
  expect(tokenLimitViews(limits).map((view) => view.text)).toEqual(expected);
});

const row = (kind: CatalogueRow["kind"], id: string, fields: Record<string, unknown>): CatalogueRow => ({ kind, id, fields, origin: "shipped", enabled: true, hidden: false, refused: null });
const card = row("model", "lab/exact", { context_length: 131072, top_provider: { max_completion_tokens: 32768 }, architecture: { output_modalities: ["text"] } });
const provider = row("provider", "local", { model_defaults: { max_completion_tokens: 16384, overrides: { defaults: { max_output_tokens: 1024 } } } });

test.each([
  [{ model: card.id, max_prompt_tokens: 96000 }, ["131,072", "96,000", "16,384"]],
  [{ model: card.id, context_length: 65536, max_completion_tokens: 8192 }, ["65,536", "Unknown", "8,192"]],
  [{ overrides: { input: { max_tokens: 4096 }, output: { modalities: ["embeddings"] } } }, ["4,096", "Unknown", "16,384"]],
])("catalogue card limits preserve provider and explicit offering precedence: %j", (fields, expected) => {
  const link = row("link", "local:exact", fields);
  const catalogue: ModelCatalogue = { labs: [], models: [card], providers: [provider], links: [link] };
  expect(tokenLimitViews(catalogueLimits(catalogue, link)).map((view) => view.text)).toEqual(expected);
});

test("provider picker retains independent numbers and their canonical source paths", () => {
  const entry = entryOf({ address: "local:exact", name: "Exact", providerId: "local", maxPromptTokens: 96000, capabilities: { input: { maxTokens: 131072 }, output: { maxTokens: 32768, modalities: ["text"] } }, sources: { "input.max_tokens": "model", "max_prompt_tokens": "user", "output.max_tokens": "link" } });
  expect(entry.limits).toMatchObject({ contextTokens: 131072, maxPromptTokens: 96000, maxOutputTokens: 32768, sources: { contextTokens: "model", maxPromptTokens: "user", maxOutputTokens: "link" } });
});

test("failed refresh exposes cached route evidence separately from effective limits", () => {
  const view = metadataRefreshView({ phase: "failed", nextAttemptAt: 1, data: [{ modelId: "exact-v1", limits: {
    maxOutputTokens: { value: 32768, source: { url: "https://example.test/models", field: "top_provider.max_completion_tokens", modelId: "exact-v1", retrievedAt: "2026-12-20T03:00:00.000Z", scope: "top_route" } },
  } }] });
  expect(view.refreshSummary).toBe("Metadata failed (cached)");
  expect(view.metadataEvidence).toContain("top_provider.max_completion_tokens; model exact-v1; top_route; retrieved 2026-12-20");
});

const metadata: HarnessLimitMetadata = { contextTokens: { value: 131072, source: { kind: "app_server", field: "context_window", modelId: "exact-v1", retrievedAt: "2026-12-20T03:00:00.000Z", scope: "installed_model", harnessVersion: "1.0.0" } } };
test.each([
  ["exact-v1", metadata, ["131,072", "Unknown", "Unknown"]],
  ["latest", metadata, ["Unknown", "Unknown", "Unknown"]],
  ["sonnet", undefined, ["Unknown", "Unknown", "Unknown"]],
])("harness picker retains only exact sourced identity: %s", (id, limits, expected) => {
  const [entry] = harnessEntries([{ harnessId: "codex", name: "Codex", models: [{ id, name: id, isDefault: true, limits }] }]);
  expect(tokenLimitViews(entry?.limits).map((view) => view.text)).toEqual(expected);
  if (id === "exact-v1") expect(entry?.limits?.sources?.contextTokens).toContain("context_window; model exact-v1; installed_model; retrieved 2026-12-20");
});
