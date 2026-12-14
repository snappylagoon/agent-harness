import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, readFileSync, writeFileSync, mkdirSync, symlinkSync, linkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseModelFiles } from "@agent-harness/core";
import { resolveModel } from "@agent-harness/plugin-providers";
import { cleanup, startServer } from "../api/Support";
import { ACCEPTANCE_PROFILE as P } from "../fixtures/browser-acceptance/Profile";
import { captureAcceptanceConfiguration, materializeAcceptanceConfiguration, parseAcceptanceConfiguration, readAcceptanceConfiguration } from "../fixtures/browser-acceptance/ModelConfiguration";
const labs = readFileSync(resolve("config/model_labs.yaml"), "utf8"), providers = readFileSync(resolve("config/model_providers.yaml"), "utf8");
const prefix = join(tmpdir(), "browser-acceptance-config-"), directories: string[] = [];
afterEach(async () => { await cleanup(); for (const dir of directories.splice(0)) { if (!dir.startsWith(prefix)) throw Error("task cleanup containment refused"); rmSync(dir, { recursive: true, force: true }); } });
function fixture() { const directory = mkdtempSync(prefix); directories.push(directory); const path = join(directory, "configuration.json"), capture = captureAcceptanceConfiguration(labs, providers); writeFileSync(path, JSON.stringify(capture)); return { directory, path, capture }; }

test("existing reference-only YAML projects only the selected DeepSeek metadata with no provider URL or unused provider reference", () => {
  const result = captureAcceptanceConfiguration(labs, providers);
  expect(result).toEqual({ version: 1, model: P.model, provider_id: P.providerId, credential_ref: P.reference, context_length: 1048576, max_completion_tokens: 393216, max_output_tokens: 8192 });
  expect(JSON.stringify(result)).not.toContain("OPENROUTER"); expect(JSON.stringify(result)).not.toContain("https:");
});
test.each([
  (text: string) => text.replace(P.reference, "synthetic-literal-credential"),
  (text: string) => text.replace(P.connection.base_url, "https://unapproved.invalid"),
  (text: string) => text.replace("read_timeout: 60", "read_timeout: 60, headers: { authorization: synthetic-literal-credential }"),
])("capture refuses changed credential or connection authority without echoing source text: %j", change => { expect(() => captureAcceptanceConfiguration(labs, change(providers))).toThrow("captured_configuration_refused"); });
test.each([
  { api_key: "synthetic-literal-credential" }, { endpoint: P.connection.base_url }, { module: "unapproved" }, { provider_id: "other" },
  { credential_ref: "synthetic-literal-credential" }, { model: "deepseek:other" }, { context_length: 1048577 }, { max_completion_tokens: 393217 }, { max_output_tokens: 8193 },
  { max_output_tokens: 8000, max_completion_tokens: 4000 },
])("closed captured JSON refuses extra fields, literal credentials, different model and unbounded limits: %j", patch => { expect(() => parseAcceptanceConfiguration(JSON.stringify({ ...captureAcceptanceConfiguration(labs, providers), ...patch }))).toThrow("captured_configuration_refused"); });
test("captured JSON refuses duplicate-key hidden literals and an oversized document", () => {
  const text = JSON.stringify(captureAcceptanceConfiguration(labs, providers));
  expect(() => parseAcceptanceConfiguration(text.replace('{', '{"credential_ref":"synthetic-literal-credential",'))).toThrow("captured_configuration_refused");
  expect(() => parseAcceptanceConfiguration(" ".repeat(4097) + text)).toThrow("captured_configuration_refused");
});
test.each(["outside_child", "hard_link", "ancestor_junction", "oversized"] as const)("actual file capture refuses %s before catalogue installation", async boundary => {
  const f = fixture(); let path = f.path, directory = f.directory;
  if (boundary === "outside_child") path = join(f.directory, "outside.json");
  if (boundary === "hard_link") linkSync(f.path, join(f.directory, "second-link.json"));
  if (boundary === "ancestor_junction") { const linked = join(f.directory, "linked"); symlinkSync(f.directory, linked, "junction"); directory = linked; path = join(linked, "configuration.json"); }
  if (boundary === "oversized") writeFileSync(f.path, " ".repeat(4097));
  await expect(readAcceptanceConfiguration(path, directory)).rejects.toThrow("captured_configuration_refused");
});
test("bounded captured bytes install only existing Catalogue/Openai registry owners without resolving a secret or making a model call", async () => {
  const f = fixture(), detached = await readAcceptanceConfiguration(f.path, f.directory), paths = await materializeAcceptanceConfiguration(f.directory, detached.configuration);
  const parsed = parseModelFiles({ text: readFileSync(paths.labs, "utf8"), source: "captured labs" }, { text: readFileSync(paths.providers, "utf8"), source: "captured providers" });
  expect(parsed.providers).toHaveLength(1); expect(parsed.providers[0]?.credentialRef).toBe(P.reference);
  const { host } = await startServer({ agent: { model: P.model } });
  await host.kernel.mount({ id: "capture-real-models", module: "@agent-harness/plugin-models/Catalogue", options: paths });
  await host.kernel.mount({ id: "capture-real-provider", module: "@agent-harness/plugin-providers/Openai" });
  const selected = resolveModel(host.kernel.root, P.model);
  expect({ id: selected.id, provider: selected.providerId, reference: selected.provider.provider.credentialRef, connection: selected.provider.provider.connection }).toEqual({ id: P.model, provider: P.providerId, reference: P.reference, connection: P.connection });
  await expect(materializeAcceptanceConfiguration(f.directory, detached.configuration)).rejects.toThrow();
});
