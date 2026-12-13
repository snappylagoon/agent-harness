import { runFeatures } from "../../Gherkin";
import { SearchAuditWorld, searchAuditSteps } from "./SearchAuditSteps";

// The audit's scenarios (docs: the search work's audit): each is a bug that was found and fixed, kept as a regression. They
// build on the search query world (a libSQL file per scenario, the hashing embedder fake).
runFeatures({
  dir: import.meta.dir,
  registry: searchAuditSteps,
  world: () => new SearchAuditWorld(),
  after: (world) => world.dispose(),
  timeoutMs: 30_000,
});
