import { runFeatures } from "../../Gherkin";
import { SearchEmbedWorld, searchEmbedSteps } from "./SearchEmbedSteps";

// The generalised embedder over turn edges, turn summaries and facts, and memory without an embedder: offline, the embedder a
// hashing fake (a second model that takes images, a window and a batch size a scenario sets, and inputs it can be told to fail on).
runFeatures({
  dir: import.meta.dir,
  registry: searchEmbedSteps,
  world: () => new SearchEmbedWorld(),
  after: (world) => world.dispose(),
  timeoutMs: 90_000,
});
