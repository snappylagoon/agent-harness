import { runFeatures } from "../../../Gherkin";
import { SideWorld, steps } from "./SideSteps";

// Kept messages carried from one compaction to the next, the compaction event's budget fields, and the operations the session side
// runs outside the agent's nodes. Offline: a scripted model, no kernel.
runFeatures({
  dir: import.meta.dir,
  registry: steps,
  world: () => new SideWorld(),
  timeoutMs: 30_000,
});
