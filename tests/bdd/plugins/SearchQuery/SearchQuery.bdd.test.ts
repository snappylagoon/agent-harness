import { runFeatures } from "../../Gherkin";
import { SearchQueryWorld, searchQuerySteps } from "./SearchQuerySteps";

runFeatures({
  dir: import.meta.dir,
  registry: searchQuerySteps,
  world: () => new SearchQueryWorld(),
  after: (world) => world.dispose(),
  timeoutMs: 30_000,
});
