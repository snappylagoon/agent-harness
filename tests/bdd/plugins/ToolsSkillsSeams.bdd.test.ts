import { runFeatures } from "../Gherkin";
import { SeamsWorld, steps } from "./ToolsSkillsSeams/Steps";

runFeatures({
  dir: `${import.meta.dir}/ToolsSkillsSeams`,
  registry: steps,
  world: () => new SeamsWorld(),
  after: (world) => world.dispose(),
  timeoutMs: 20_000,
});
