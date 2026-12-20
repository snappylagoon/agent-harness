import { runFeatures } from "../Gherkin";
import { HarnessWorld, harnessSteps } from "./Harnesses/HarnessSteps";

runFeatures({
  dir: `${import.meta.dir}/Harnesses`,
  registry: harnessSteps,
  world: () => new HarnessWorld(),
  after: (world) => world.dispose(),
  timeoutMs: 30_000,
});
