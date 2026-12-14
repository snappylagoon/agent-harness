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
    expect(provider?.connection["profile"]).toBe("apex-dev");
  });
});
