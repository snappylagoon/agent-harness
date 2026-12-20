import { runFeatures } from "../../../Gherkin";
import { TraceWorld, steps } from "./TraceSteps";

runFeatures({
  dir: import.meta.dir,
  registry: steps,
  world: () => new TraceWorld(),
  after: (world) => world.dispose(),
  timeoutMs: 60_000,
});
