import { runFeatures } from "../../Gherkin";
import { PromptsWorld, steps } from "./PromptsSteps";

// The prompts plugin: config/prompts into the prompts registry, followed live, and what an operation call is sent. Offline: a
// scripted model, temp folders only.
runFeatures({
  dir: import.meta.dir,
  registry: steps,
  world: () => new PromptsWorld(),
  after: (world) => world.dispose(),
  timeoutMs: 30_000,
});
