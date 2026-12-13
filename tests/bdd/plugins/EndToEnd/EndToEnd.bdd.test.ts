import { runFeatures } from "../../Gherkin";
import { EndToEndWorld, endToEndSteps } from "./EndToEndSteps";

// A whole deployment from one plugins file (models, providers, harnesses, tools, skills, storage, clock), offline: a scripted
// provider, a stub CLI, real files on disk. Then it is edited live, without restarting the kernel. Runs with every `bun test`.
runFeatures({
  dir: import.meta.dir,
  registry: endToEndSteps,
  world: () => new EndToEndWorld(),
  after: (world) => world.dispose(),
  timeoutMs: 60_000,
});
