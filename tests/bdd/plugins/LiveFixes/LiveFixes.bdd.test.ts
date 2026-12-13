import { runFeatures } from "../../Gherkin";
import { LiveFixesWorld, liveFixesSteps } from "./LiveFixesSteps";

// Fixes found by the live checks (docs/specs/reports/LIVE_SEARCH_CHECK.md): one feature per defect, each with the real failing output as its fixture.
runFeatures({
  dir: import.meta.dir,
  registry: liveFixesSteps,
  world: () => new LiveFixesWorld(),
  after: (world) => world.dispose(),
  timeoutMs: 90_000,
  skip: (tags) => (tags.includes("@known_bug") ? "known bug (see the scenario's comment)" : null),
});
