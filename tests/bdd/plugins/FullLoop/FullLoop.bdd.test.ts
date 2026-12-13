import { runFeatures } from "../../Gherkin";
import "./CompactionSteps";
import { FullLoopWorld, fullLoopSteps } from "./FullLoopSteps";

// A whole agent turn, driven by the registries only: the model and its provider, the tools, the skills and the harness come from
// plugins; the model is scripted and asks for real tool calls across several iterations. Then the same turns inside sessions kept
// on the storage seam, and the trace that explains them from stored data alone. Offline. Runs with every `bun test`.
runFeatures({
  dir: import.meta.dir,
  registry: fullLoopSteps,
  world: () => new FullLoopWorld(),
  after: (world) => world.dispose(),
  timeoutMs: 60_000,
});
