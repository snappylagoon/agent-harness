import { runFeatures } from "../../../Gherkin";
import { PromptsSessionWorld, steps } from "./SessionSteps";

runFeatures({
  dir: import.meta.dir,
  registry: steps,
  world: () => new PromptsSessionWorld(),
  after: (world) => world.dispose(),
  timeoutMs: 90_000,
});
