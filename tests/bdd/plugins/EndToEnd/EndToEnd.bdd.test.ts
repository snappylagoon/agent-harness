import "@agent-harness/host/PluginBindings";
import { runFeatures } from "../../Gherkin";
import { EndToEndWorld, endToEndSteps } from "./EndToEndSteps";

runFeatures({
  dir: import.meta.dir,
  registry: endToEndSteps,
  world: () => new EndToEndWorld(),
  after: (world) => world.dispose(),
  timeoutMs: 60_000,
});
