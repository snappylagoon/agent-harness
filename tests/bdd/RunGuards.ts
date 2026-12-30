import { readdirSync } from "node:fs";
import { join } from "node:path";

import { goldenBunCommand } from "../../scripts/golden/BunCommand";

const bun = (...args: string[]): string[] => goldenBunCommand([process.execPath, ...args], process.env["LIVE"] === "1");

const PATTERN = "spelled in one place|imports itself|snake_case|vocabulary|spelled in their home|has one definition|registered once|public entries|shrink|unit-path files|shared UI controls|every row names an existing report";
// The first pass runs these files in full, before the filtered guard pass.
const { scripts } = await Bun.file(join(import.meta.dir, "../../package.json")).json();
const LINT_TESTS = new Set<string>(scripts["test:plugin-lint"].split(/\s+/));

const architecture = Bun.spawnSync(bun("run", "lint:architecture:strict"), {
  stdout: "inherit", stderr: "inherit", timeout: 90_000,
});
if (architecture.exitCode !== 0) process.exit(1);

const lint = Bun.spawnSync(bun("run", "test:plugin-lint"), {
  stdout: "inherit", stderr: "inherit", timeout: 110_000,
});
if (lint.exitCode !== 0) process.exit(1);

const guardFiles = readdirSync(join(import.meta.dir, "..", "guards"))
  .filter((name) => /\.test\.tsx?$/.test(name) && !LINT_TESTS.has(`tests/guards/${name}`))
  .sort()
  .map((name) => `tests/guards/${name}`);

const guards = Bun.spawnSync(bun("test", "tests/bdd/Fake.bdd.test.ts", "tests/core/ModelVocabularyGuard.test.ts", ...guardFiles, "-t", PATTERN), {
  stdout: "inherit",
  stderr: "inherit",
});
process.exit(guards.exitCode);
