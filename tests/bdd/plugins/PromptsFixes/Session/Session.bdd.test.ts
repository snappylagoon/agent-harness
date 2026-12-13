import { runFeatures } from "../../../Gherkin";
import { PromptsSessionWorld, steps } from "./SessionSteps";

// The memory resolution's judge reads config/prompts through the session environment, and the trace shows a summary's budget. A
// whole deployment on the storage seam, offline: models are scripted, the embedder is a hashing fake.
runFeatures({
  dir: import.meta.dir,
  registry: steps,
  world: () => new PromptsSessionWorld(),
  after: (world) => world.dispose(),
  timeoutMs: 90_000,
});
