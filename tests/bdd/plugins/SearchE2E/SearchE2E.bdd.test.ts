import { runFeatures } from "../../Gherkin";
import { SearchE2EWorld, searchE2ESteps } from "./SearchE2ESteps";

runFeatures({
  dir: import.meta.dir,
  registry: searchE2ESteps,
  world: () => new SearchE2EWorld(),
  after: (world) => world.dispose(),
  timeoutMs: 90_000,
  skip: (tags) => (tags.includes("@known_bug") ? "known bug (see the scenario's comment)" : null),
});
