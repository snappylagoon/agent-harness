import { runFeatures } from "../Gherkin";
import { KernelWorld, kernelSteps } from "./KernelFeatures/KernelSteps";

runFeatures({
  dir: `${import.meta.dir}/KernelFeatures`,
  registry: kernelSteps,
  world: () => new KernelWorld(),
  after: (world) => world.dispose(),
  timeoutMs: 10_000,
});
