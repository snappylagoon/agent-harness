import { runFeatures } from "../Gherkin";
import { HarnessWorld, harnessSteps } from "./Harnesses/HarnessSteps";

// The harness plugins (our own loop, claude_code, pi) and the router, mounted from config rows. Offline: claude_code runs a
// stub executable, the agent's model is scripted. Live harness scenarios stay in their own existing features.
runFeatures({
  dir: `${import.meta.dir}/Harnesses`,
  registry: harnessSteps,
  world: () => new HarnessWorld(),
  after: (world) => world.dispose(),
  timeoutMs: 30_000,
});
