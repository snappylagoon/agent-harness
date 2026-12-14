import { describe, expect, test } from "bun:test";
import { join } from "node:path";

import { readModelFiles } from "@agent-harness/core/models/File";

const PROFILE = join(import.meta.dir, "..", "..", "config", "profiles", "pc-aws-sso");

describe("pc-aws-sso profile", () => {
  const files = readModelFiles({ labs: join(PROFILE, "model_labs.yaml"), providers: join(PROFILE, "model_providers.yaml"), user: null });

  test("serves the API-key providers and the three Bedrock providers", () => {
    expect([...new Set(files.providerModels.map((model) => model.providerId))]).toEqual(["deepseek", "openrouter", "bedrock-eu", "bedrock-us", "bedrock-eu-north"]);
  });

  test.each(["bedrock-eu", "bedrock-us", "bedrock-eu-north"])("%s uses the SSO profile", (id) => {
    const provider = files.providers.find((row) => row.id === id);
    expect(provider?.connection["profile"]).toBe("root-dev");
  });

  test.each([
    ["eu.anthropic.claude-haiku-5-5", "0.00000011", "0.00000055"],
    ["global.anthropic.claude-haiku-5-5", "0.0000001", "0.0000005"],
    ["eu.anthropic.claude-haiku-4-5-20251001-v1:0", "0.0000011", "0.0000055"],
    ["global.anthropic.claude-haiku-4-5-20251001-v1:0", "0.000001", "0.000005"],
  ])("Haiku offering %s is priced per token (AWS Price List, 2026-12-14)", (id, prompt, completion) => {
    const model = files.providerModels.find((row) => row.providerId === "bedrock-eu" && row.id === id);
    expect(model?.pricing?.prompt).toBe(prompt);
    expect(model?.pricing?.completion).toBe(completion);
  });

  test("Haiku 5.5 is the first Haiku of bedrock-eu", () => {
    const haiku = files.providerModels.filter((row) => row.providerId === "bedrock-eu" && row.id.includes("haiku"));
    expect(haiku[0]?.id).toBe("eu.anthropic.claude-haiku-5-5");
  });
});
