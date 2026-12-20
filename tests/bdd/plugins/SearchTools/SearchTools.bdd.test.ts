import { runFeatures } from "../../Gherkin";
import { SearchToolsWorld, searchToolsSteps } from "./SearchToolsSteps";

runFeatures({
  dir: import.meta.dir,
  registry: searchToolsSteps,
  world: () => new SearchToolsWorld(),
  after: (world) => world.dispose(),
  timeoutMs: 30_000,
});
