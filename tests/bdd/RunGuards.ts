import { readdirSync } from "node:fs";
import { join } from "node:path";

const PATTERN = "spelled in one place|imports itself|snake_case|vocabulary|spelled in their home|has one definition|registered once|public entries|shrink|unit-path files|shared UI controls";
const LINT_TESTS = new Set(["EngineLint.test.ts", "LintManifest.test.ts", "PluginLintFixtures.test.ts", "PluginLintPolicy.test.ts"]);

const lint = Bun.spawnSync([process.execPath, "run", "test:plugin-lint"], {
  stdout: "inherit", stderr: "inherit", timeout: 110_000,
});
if (lint.exitCode !== 0) process.exit(1);

const guardFiles = readdirSync(join(import.meta.dir, "..", "guards"))
  .filter((name) => /\.test\.tsx?$/.test(name) && !LINT_TESTS.has(name))
  .sort()
  .map((name) => `tests/guards/${name}`);

const guards = Bun.spawnSync([process.execPath, "test", "tests/bdd/Fake.bdd.test.ts", "tests/core/ModelVocabularyGuard.test.ts", ...guardFiles, "-t", PATTERN], {
  stdout: "inherit",
  stderr: "inherit",
});
process.exit(guards.exitCode);
