import { runFeatures } from "../Gherkin";
import { ReloadWorld, reloadSteps } from "./ReloadSteps";

runFeatures({
  dir: `${import.meta.dir}/ReloadFeatures`,
  registry: reloadSteps,
  world: () => new ReloadWorld(),
  after: (world) => world.disposeAsync(),
  timeoutMs: 30_000,
});
