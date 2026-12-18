// `bun run test:guards`: only the fast invariants (naming, vocabulary, package layers, schema spelling), so a break shows in seconds.
// The pattern has a `|`, which Windows cannot pass through a package.json script, hence this file.
const PATTERN = "spelled in one place|imports itself|snake_case|vocabulary|spelled in their home|has one definition|registered once|public entries|shrink|unit-path files";
const guards = Bun.spawnSync([process.execPath, "test", "tests/bdd/Fake.bdd.test.ts", "tests/core/ModelVocabularyGuard.test.ts", "tests/guards", "-t", PATTERN], {
  stdout: "inherit",
  stderr: "inherit",
});
process.exit(guards.exitCode);
