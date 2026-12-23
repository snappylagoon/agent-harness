import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, test } from "bun:test";

import { fileModelsCache } from "@agent-harness/plugin-providers/Anthropic";

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

describe("the discovered models file of the Messages provider", () => {
  test("keeps what a probe found, so reading it back still offers reasoning", () => {
    const dir = mkdtempSync(join(tmpdir(), "models-cache-"));
    dirs.push(dir);
    const cache = fileModelsCache(dir);
    const probed = { reasoning: "supported", tools: "supported", image: "unknown" } as const;
    cache.write("gw", [{ id: "vendor-model-0043", displayName: "Vendor", maxOutputTokens: 4096, capabilities: probed }, { id: "plain" }]);
    const [first, second] = cache.read("gw");
    expect(first?.capabilities).toEqual(probed);
    expect(second?.capabilities).toBeUndefined();
    expect(JSON.parse(readFileSync(join(dir, "gw-models.json"), "utf8")).data[1]).toEqual({ id: "plain" });
  });
});
