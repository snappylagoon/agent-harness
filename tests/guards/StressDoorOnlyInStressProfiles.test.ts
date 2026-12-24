import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { trackedFiles } from "./Imports";
import { ROOT } from "./SourceScan";

// The stress door mints a token for the stress driver: only a `stress-*` profile may mount it.
const DOOR_MODULE = /\/StressDoor$/;
const STRESS_PROFILE = /^config\/profiles\/(stress-[a-z0-9-]+)\//;

const pluginLists = trackedFiles(["config"], [".yaml"]).filter((file) => /^config\/plugins[^/]*\.yaml$/.test(file) || /^config\/profiles\/[^/]+\/plugins\.yaml$/.test(file));

function doorRows(file: string): number {
  const parsed = Bun.YAML.parse(readFileSync(join(ROOT, file), "utf8")) as { plugins?: { module?: string }[] } | null;
  return (parsed?.plugins ?? []).filter((row) => DOOR_MODULE.test(row.module ?? "")).length;
}

describe("the stress door", () => {
  test("the scan sees the plugin lists", () => {
    expect(pluginLists.length).toBeGreaterThanOrEqual(3);
    expect(pluginLists.some((file) => STRESS_PROFILE.test(file))).toBe(true);
  });

  test.each(pluginLists.map((file) => [file, STRESS_PROFILE.test(file) ? 1 : 0] as const))("%s mounts the door %d time(s)", (file, expected) => {
    expect(doorRows(file)).toBe(expected);
  });

  const providerFiles = trackedFiles(["config/profiles"], [".yaml"]).filter((file) => STRESS_PROFILE.test(file) && file.endsWith("/model_providers.yaml"));

  test("there is a providers file per stress profile", () => {
    expect(providerFiles.length).toBeGreaterThanOrEqual(2);
  });

  test.each(providerFiles)("%s has no credential_ref", (file) => {
    expect(readFileSync(join(ROOT, file), "utf8")).not.toMatch(/^\s*credential_ref\s*:/m);
  });
});
