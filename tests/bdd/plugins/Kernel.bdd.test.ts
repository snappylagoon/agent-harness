import { runFeatures } from "../Gherkin";
import { KernelWorld, kernelSteps } from "./KernelFeatures/KernelSteps";

// The plugin kernel: registries, seams, boot from config rows. Tiny in-test plugins; deterministic; runs with every `bun test`.
runFeatures({
  dir: `${import.meta.dir}/KernelFeatures`,
  registry: kernelSteps,
  world: () => new KernelWorld(),
  after: (world) => world.dispose(),
  timeoutMs: 10_000,
});
