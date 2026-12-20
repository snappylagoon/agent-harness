import { runFeatures } from "../../Gherkin";
import { MemoryWorld, memorySteps } from "./MemorySteps";

runFeatures({
  dir: import.meta.dir,
  registry: memorySteps,
  world: () => new MemoryWorld(),
  after: (world) => world.dispose(),
  timeoutMs: 90_000,
});
