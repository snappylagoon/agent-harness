import { runFeatures } from "../../Gherkin";
import { SearchEmbedWorld, searchEmbedSteps } from "./SearchEmbedSteps";

runFeatures({
  dir: import.meta.dir,
  registry: searchEmbedSteps,
  world: () => new SearchEmbedWorld(),
  after: (world) => world.dispose(),
  timeoutMs: 90_000,
});
