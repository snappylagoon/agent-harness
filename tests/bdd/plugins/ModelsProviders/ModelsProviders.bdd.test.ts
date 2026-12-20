import { runFeatures } from "../../Gherkin";
import { ModelsProvidersWorld, modelsProvidersSteps } from "./Steps";

runFeatures({
  dir: import.meta.dir,
  registry: modelsProvidersSteps,
  world: () => new ModelsProvidersWorld(),
  after: (world) => world.dispose(),
  timeoutMs: 10_000,
});
