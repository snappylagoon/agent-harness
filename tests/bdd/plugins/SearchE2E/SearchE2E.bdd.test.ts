import { runFeatures } from "../../Gherkin";
import { SearchE2EWorld, searchE2ESteps } from "./SearchE2ESteps";

// The packages of memory and session search together, offline: a kernel of the standard plugins, real turns on a scripted model, the
// journal's edges and queue, the embedder's drain over a hashing fake, and the four tools called as a person of a tenant. Run on a
// database with `STORAGE_URL=sqlite: bun test ...` or `bun examples/WithPostgres.ts bun test ...`.
runFeatures({
  dir: import.meta.dir,
  registry: searchE2ESteps,
  world: () => new SearchE2EWorld(),
  after: (world) => world.dispose(),
  timeoutMs: 90_000,
  // a scenario tagged @known_bug shows a bug that is open: it stays in the suite, skipped, until the fix removes the tag
  skip: (tags) => (tags.includes("@known_bug") ? "known bug (see the scenario's comment)" : null),
});
