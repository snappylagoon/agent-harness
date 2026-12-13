import { runFeatures } from "../Gherkin";
import { ReloadWorld, reloadSteps } from "./ReloadSteps";

// Plugin reload on Bun: real files on disk, a real Cordis context, no mocks. Run with every `bun test`.
runFeatures({
  dir: `${import.meta.dir}/ReloadFeatures`,
  registry: reloadSteps,
  world: () => new ReloadWorld(),
  after: (world) => world.disposeAsync(),
  timeoutMs: 30_000,
});
