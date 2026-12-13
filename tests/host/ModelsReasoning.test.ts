import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { claudeProfile, requestFields } from "@agent-harness/core/bindings/bedrock/Claude";
import { isAiCallError } from "@agent-harness/core/generation/Result";
import { HARNESS_NAME } from "@agent-harness/core/Identity";
import { createHost } from "@agent-harness/host";
import type { IHost, ModelOffering } from "@agent-harness/host";


// The reasoning levels of the imported Bedrock catalogue fixture (config/model_labs.yaml and config/model_providers.yaml), read by the same plugin the sidecar
// mounts: what `models.list` answers for each Claude, on the wire (sets as arrays), and that the Claude binding accepts every level offered.

const ROOT = join(import.meta.dir, "..", "..");
// the REST encoder of the API app, the one `GET /api/v1/harness/models` answers through
const { jsonable } = (await import(join(ROOT, "apps", `${HARNESS_NAME}-api`, "src", "Encode.ts"))) as { jsonable: (value: unknown) => unknown };
let dir = "";
let host: IHost;
let claudes: readonly ModelOffering[] = [];

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "models-reasoning-"));
  host = await createHost({
    plugins: [
      { id: "clock", module: "@agent-harness/plugin-clock/System" },
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/m.db` } },
      { id: "models", module: "@agent-harness/plugin-models/Catalogue", options: { labs: join(ROOT, "tests", "fixtures", "model-catalogue", "bedrock-model_labs.yaml"), providers: join(ROOT, "tests", "fixtures", "model-catalogue", "bedrock-model_providers.yaml") } },
      { id: "bedrock", module: "@agent-harness/plugin-providers/Bedrock" },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: ["hi"] } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
    ] as never,
    agent: { model: "fake:scripted" },
  });
  claudes = (await host.models()).filter((offering) => offering.modelId.includes("anthropic.claude"));
});

afterAll(async () => {
  await host.dispose();
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {
    // a file the OS still holds is a temp file: left for it
  }
});

const wire = (offering: ModelOffering): { input: { reasoning: { mandatory: boolean; supportedEfforts: string[] } } } => JSON.parse(JSON.stringify(jsonable(offering.capabilities)));

describe("the reasoning of the imported Claude offerings, as models.list sends it", () => {
  test.each([
    ["claude-sonnet-5-5", true, ["max", "xhigh", "high", "medium", "low"]],
    ["claude-haiku-5-5", true, ["max", "xhigh", "high", "medium", "low"]],
    ["claude-sonnet-4-6", false, ["max", "high", "medium", "low", "off"]],
    ["claude-haiku-4-5", false, ["high", "medium", "low", "off"]],
  ])("%s: mandatory %p, efforts %j", (id, mandatory, efforts) => {
    const offering = claudes.find((one) => one.modelId.includes(id));
    expect(offering).toBeDefined();
    const { reasoning } = wire(offering!).input;
    expect({ mandatory: reasoning.mandatory, efforts: [...reasoning.supportedEfforts].sort() }).toEqual({ mandatory, efforts: [...efforts].sort() });
  });

  test("every level offered is one the Claude binding accepts, and a mandatory model never offers off", () => {
    expect(claudes.length).toBeGreaterThan(0);
    for (const offering of claudes) {
      const { reasoning } = wire(offering).input;
      const profile = claudeProfile(offering.modelId)!;
      expect(reasoning.supportedEfforts.includes("off")).toBe(!reasoning.mandatory);
      for (const effort of reasoning.supportedEfforts) {
        expect(isAiCallError(requestFields(profile, { reasoning: effort, maxOutputTokens: 64_000 } as never))).toBe(false);
      }
    }
  });
});
