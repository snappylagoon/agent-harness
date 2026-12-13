import { runFeatures } from "../../Gherkin";
import { ModelsProvidersWorld, modelsProvidersSteps } from "./Steps";

// The models and providers plugins on a kernel, with the scripted fake provider: in process, no network, no credentials.
runFeatures({
  dir: import.meta.dir,
  registry: modelsProvidersSteps,
  world: () => new ModelsProvidersWorld(),
  after: (world) => world.dispose(),
  timeoutMs: 10_000,
});
