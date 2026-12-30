import { expect, test } from "bun:test";
import { join, resolve } from "node:path";
import { isolatedBuildDirectory, isolatedCatalogModule } from "../../apps/agent-harness-app/scripts/IsolatedBuild";

test("isolated output requires an explicit absolute path; normal builds stay unchanged", () => {
  expect(isolatedBuildDirectory({})).toBeUndefined();
  expect(() => isolatedBuildDirectory({ AGENT_HARNESS_ISOLATED_BUILD_DIR: "relative" })).toThrow();
  const output = resolve(".cache/isolated-fixture");
  expect(isolatedBuildDirectory({ AGENT_HARNESS_ISOLATED_BUILD_DIR: output })).toBe(output);
});

test("frontend redirects only the owning generated catalogs to isolated output", () => {
  const root = resolve(import.meta.dir, "../.."), output = resolve(root, ".cache/isolated-fixture");
  const owner = join(root, "packages/i18n/src/Engine.ts");
  for (const name of ["en", "en-XA", "Types"]) {
    expect(isolatedCatalogModule(`./generated/${name}`, owner, root, output)).toBe(join(output, "i18n/src/generated", `${name}.ts`));
  }
  expect(isolatedCatalogModule("./generated/en", owner, root, undefined)).toBeUndefined();
  expect(isolatedCatalogModule("./generated/en", join(root, "other/Engine.ts"), root, output)).toBeUndefined();
  expect(isolatedCatalogModule("./generated/../../other", owner, root, output)).toBeUndefined();
});
