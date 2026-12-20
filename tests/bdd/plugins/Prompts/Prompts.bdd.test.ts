import { runFeatures } from "../../Gherkin";
import { PromptsWorld, steps } from "./PromptsSteps";

runFeatures({
  dir: import.meta.dir,
  registry: steps,
  world: () => new PromptsWorld(),
  after: (world) => world.dispose(),
  timeoutMs: 30_000,
});
