import { runFeatures } from "../../../Gherkin";
import { PromptsWorld } from "../../Prompts/PromptsSteps";
import { steps } from "./PromptsFixesSteps";

runFeatures({
  dir: import.meta.dir,
  registry: steps,
  world: () => new PromptsWorld(),
  after: (world) => world.dispose(),
  timeoutMs: 30_000,
});
