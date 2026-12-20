import { runFeatures } from "../../../Gherkin";
import { SideWorld, steps } from "./SideSteps";

runFeatures({
  dir: import.meta.dir,
  registry: steps,
  world: () => new SideWorld(),
  timeoutMs: 30_000,
});
