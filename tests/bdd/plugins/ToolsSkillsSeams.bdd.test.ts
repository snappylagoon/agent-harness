import { runFeatures } from "../Gherkin";
import { SeamsWorld, steps } from "./ToolsSkillsSeams/Steps";

// Tool, skill, storage and clock plugins over the existing code: offline, in process, temp folders only.
runFeatures({
  dir: `${import.meta.dir}/ToolsSkillsSeams`,
  registry: steps,
  world: () => new SeamsWorld(),
  after: (world) => world.dispose(),
  timeoutMs: 20_000,
});
