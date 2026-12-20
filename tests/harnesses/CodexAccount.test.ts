import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { discoverCodexModels, hasChatGptAccount, readCodexAccountUsage } from "@agent-harness/harnesses/codex/Account";
import { captureCodexRuntime, codexBuildEnvironment, codexBuildRuntime } from "@agent-harness/harnesses/codex/Runtime";

describe("Codex account discovery", () => {
  test.each(["signed-out", "api-key", "account"])("limits use the CLI account route: %s", async mode => {
    const usage = await readCodexAccountUsage({ command: [process.execPath, join(import.meta.dir, "CodexAppServerStub.ts"), mode], env: {} });
    expect(usage?.windows.map(window => window.usedPercent) ?? null).toEqual(mode === "account" ? [12, 3] : null);
  });
  test.each(["signed-out", "api-key"])("%s exposes no subscription models", async (mode) => {
    expect(await discoverCodexModels({ command: [process.execPath, join(import.meta.dir, "CodexAppServerStub.ts"), mode], env: {} })).toEqual([]);
  });
  test("paginates, hides hidden models, deduplicates and stops repeated cursors", async () => {
    expect(await discoverCodexModels({ command: [process.execPath, join(import.meta.dir, "CodexAppServerStub.ts"), "account"], env: {} })).toEqual([
      { id: "native-one", name: "Native one", default: true, reasoning: { supportedEfforts: ["off", "low", "medium", "high", "max", "ultra", "persistent"], defaultEffort: "medium" } }, { id: "native-two", name: "native-two", default: false },
    ]);
  });
  test("malformed reasoning metadata stays unknown", async () => {
    const models = await discoverCodexModels({ command: [process.execPath, join(import.meta.dir, "CodexAppServerStub.ts"), "malformed-reasoning"], env: {} });
    expect(models[0]?.reasoning).toBeUndefined();
  });
  test("known account models carry sourced token limits", async () => {
    const models = await discoverCodexModels({ command: [process.execPath, join(import.meta.dir, "CodexAppServerStub.ts"), "known-limits"], env: {} });
    expect(models).toHaveLength(1);
    expect([models[0]?.limits?.contextTokens?.value, models[0]?.limits?.maxPromptTokens?.value, models[0]?.limits?.maxOutputTokens?.value]).toEqual([1050000, 922000, 128000]);
    expect(models[0]?.limits?.contextTokens?.source).toMatchObject({ kind: "app_server", field: "max_context_tokens", modelId: "gpt-6-luna", scope: "installed_model" });
  });
  test.each([null, {}, { account: null }, { account: { type: "apiKey" } }])("rejects non-ChatGPT account %j", (value) => expect(hasChatGptAccount(value)).toBe(false));
});

test("managed runtime preserves installation and profile references while excluding credentials", () => {
  const runtime = captureCodexRuntime({ PATH: "", CODEX_HOME: "custom-codex-home", USERPROFILE: "user-home", OPENAI_API_KEY: "secret", AWS_SECRET_ACCESS_KEY: "secret", HTTP_PROXY: "secret" });
  expect(runtime.command).toBeNull();
  expect(runtime.env.CODEX_HOME).toBe("custom-codex-home");
  expect(Object.keys(runtime.env)).not.toContain("OPENAI_API_KEY");
  const encoded = codexBuildEnvironment({ PATH: "", CODEX_HOME: "custom-codex-home", OPENAI_API_KEY: "secret" });
  expect(JSON.stringify(encoded)).not.toContain("secret");
  expect(codexBuildRuntime(encoded).env.CODEX_HOME).toBe("custom-codex-home");
});
