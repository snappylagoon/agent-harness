import { describe, expect, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { desktopRows } from "@agent-harness/api/DesktopProfile";
import { BUNDLED_MODULES } from "@agent-harness/api/Modules";
import { readModelFiles } from "@agent-harness/core/models/File";
import { createHost } from "@agent-harness/host";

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

  test.each([
    ["eu.anthropic.claude-haiku-5-5", "0.00000011", "0.00000055"],
    ["global.anthropic.claude-haiku-5-5", "0.0000001", "0.0000005"],
    ["eu.anthropic.claude-haiku-4-5-20251001-v1:0", "0.0000011", "0.0000055"],
    ["global.anthropic.claude-haiku-4-5-20251001-v1:0", "0.000001", "0.000005"],
    ["eu.anthropic.claude-sonnet-5-5", "0.0000022", "0.000011"],
    ["eu.anthropic.claude-sonnet-4-6", "0.0000033", "0.0000165"],
    ["global.zai.glm-5.3", "0.00000168", "0.00000528"],
  ])("offering %s is priced per token (docs/PRICING.md, read 2026-12-14)", (id, prompt, completion) => {
    const model = files.providerModels.find((row) => row.providerId === "bedrock-eu" && row.id === id);
    expect(model?.pricing?.prompt).toBe(prompt);
    expect(model?.pricing?.completion).toBe(completion);
  });

  test("Haiku 5.5 is the first Haiku of bedrock-eu", () => {
    const haiku = files.providerModels.filter((row) => row.providerId === "bedrock-eu" && row.id.includes("haiku"));
    expect(haiku[0]?.id).toBe("eu.anthropic.claude-haiku-5-5");
  });
});

// The Claude and GLM offerings the desktop picker must offer from this profile, with the Bedrock inference profile each is called by.
const BEDROCK_EU = [
  "eu.anthropic.claude-haiku-5-5",
  "global.anthropic.claude-haiku-5-5",
  "eu.anthropic.claude-haiku-4-5-20251001-v1:0",
  "global.anthropic.claude-haiku-4-5-20251001-v1:0",
  "eu.anthropic.claude-sonnet-5-5",
  "eu.anthropic.claude-sonnet-4-6",
  "global.zai.glm-5.3",
];

describe("pc-aws-sso as the desktop engine loads it", () => {
  // The engine's own plugin rows (config/plugins.desktop.yaml through desktopRows), over the profile copied where the build puts it.
  async function engineModels() {
    const resources = mkdtempSync(join(tmpdir(), "profile-resources-"));
    const data = mkdtempSync(join(tmpdir(), "profile-data-"));
    mkdirSync(resources, { recursive: true });
    for (const name of ["model_labs.yaml", "model_providers.yaml"]) copyFileSync(join(PROFILE, name), join(resources, name));
    const rows = desktopRows(data, resources).filter((row) => /plugin-(clock\/System|storage\/Storage|models\/Catalogue|providers\/)/.test(String(row["module"])));
    const host = await createHost({ plugins: rows as never, modules: BUNDLED_MODULES });
    return { host, offerings: await host.models() };
  }

  test.each(BEDROCK_EU)("lists %s and resolves it to a provider and a wire id", async (id) => {
    const { host, offerings } = await engineModels();
    try {
      const found = offerings.find((offering) => offering.address === `bedrock-eu:${id}`);
      expect(found?.modelId).toBe(id);
      expect(found?.pricing).not.toBeNull();
      const resolved = await host.client.resolve(`bedrock-eu:${id}`);
      expect(resolved).toMatchObject({ provider: { id: "bedrock-eu", protocol: "bedrock_converse" }, model: { id } });
    } finally {
      await host.dispose();
    }
  });

  test.each(["bedrock-us", "bedrock-eu-north"])("has the provider %s too", async (id) => {
    const { host, offerings } = await engineModels();
    try {
      expect(offerings.some((offering) => offering.providerId === id)).toBe(true);
    } finally {
      await host.dispose();
    }
  });
});
