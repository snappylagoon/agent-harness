import { runFeatures } from "../../Gherkin";
import { SearchMcpWorld, searchMcpSteps } from "./SearchToolsMcpSteps";

runFeatures({
  dir: import.meta.dir,
  registry: searchMcpSteps,
  world: () => new SearchMcpWorld(),
  after: (world) => world.dispose(),
  timeoutMs: 90_000,
});
