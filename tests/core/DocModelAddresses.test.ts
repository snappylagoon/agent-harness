import { expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { defaultClient } from "@agent-harness/core/bindings/Defaults";
import { isAiCallError } from "@agent-harness/core/generation/Result";

const ROOT = join(import.meta.dir, "..", "..");
const REPORTS = new Set(["LIVE_BEDROCK_CHECK.md", "LIVE_SEARCH_CHECK.md"]);
const ADDRESS = /\bbedrock-(?:eu|us|eu-north)[a-z-]*:[A-Za-z0-9][A-Za-z0-9._/:-]*[A-Za-z0-9]/g;

function quoted(): Map<string, string[]> {
  const found = new Map<string, string[]>();
  const files = [
    ...readdirSync(join(ROOT, "docs")).filter((name) => name.endsWith(".md") && !REPORTS.has(name)).map((name) => join("docs", name)),
    ...readdirSync(join(ROOT, "examples")).filter((name) => name.endsWith(".ts")).map((name) => join("examples", name)),
  ];
  for (const file of files) {
    for (const address of readFileSync(join(ROOT, file), "utf8").match(ADDRESS) ?? []) {
      found.set(address, [...(found.get(address) ?? []), file]);
    }
  }
  return found;
}

test("every Bedrock model address quoted in docs and examples is served", async () => {
  const client = defaultClient({ AGENT_HARNESS_MODEL_LABS: join(ROOT, "tests/fixtures/model-catalogue/bedrock-model_labs.yaml"), AGENT_HARNESS_MODEL_PROVIDERS: join(ROOT, "tests/fixtures/model-catalogue/bedrock-model_providers.yaml") });
  const offenders: string[] = [];
  for (const [address, files] of quoted()) {
    const capabilities = await client.capabilities(address);
    if (isAiCallError(capabilities)) {
      offenders.push(`${address} (${capabilities.code}) in ${[...new Set(files)].join(", ")}`);
    }
  }
  expect(offenders).toEqual([]);
});
