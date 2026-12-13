import { runFeatures } from "../../../Gherkin";
import { TraceWorld, steps } from "./TraceSteps";

// The trace of a compaction shows its budget. A whole agent turn inside sessions on the storage seam, offline.
runFeatures({
  dir: import.meta.dir,
  registry: steps,
  world: () => new TraceWorld(),
  after: (world) => world.dispose(),
  timeoutMs: 60_000,
});
