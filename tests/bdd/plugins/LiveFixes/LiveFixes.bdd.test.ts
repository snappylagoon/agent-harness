import { runFeatures } from "../../Gherkin";
import { LiveFixesWorld, liveFixesSteps } from "./LiveFixesSteps";

runFeatures({
  dir: import.meta.dir,
  registry: liveFixesSteps,
  world: () => new LiveFixesWorld(),
  after: (world) => world.dispose(),
  timeoutMs: 90_000,
  skip: (tags) => (tags.includes("@known_bug") ? "known bug (see the scenario's comment)" : null),
});
