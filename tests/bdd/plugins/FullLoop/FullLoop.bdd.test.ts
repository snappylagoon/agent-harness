import { runFeatures } from "../../Gherkin";
import "./CompactionSteps";
import { FullLoopWorld, fullLoopSteps } from "./FullLoopSteps";

runFeatures({
  dir: import.meta.dir,
  registry: fullLoopSteps,
  world: () => new FullLoopWorld(),
  after: (world) => world.dispose(),
  timeoutMs: 60_000,
});
