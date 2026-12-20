import { SearchToolsWorld } from "../SearchTools/SearchToolsSteps";
import { liveFixes2Steps } from "./LiveFixes2Steps";
import { runFeatures } from "../../Gherkin";

runFeatures({
  dir: import.meta.dir,
  registry: liveFixes2Steps,
  world: () => new SearchToolsWorld(),
  after: (world) => world.dispose(),
  timeoutMs: 30_000,
});
