import { runFeatures } from "../../../Gherkin";
import { PromptsWorld } from "../../Prompts/PromptsSteps";
import { steps } from "./PromptsFixesSteps";

// Prompt ids (`op_<operation>`), the update rule as a prompt of its own, and the refusal of a file that forgets its parameters.
// Offline: a scripted model, temp folders only.
runFeatures({
  dir: import.meta.dir,
  registry: steps,
  world: () => new PromptsWorld(),
  after: (world) => world.dispose(),
  timeoutMs: 30_000,
});
