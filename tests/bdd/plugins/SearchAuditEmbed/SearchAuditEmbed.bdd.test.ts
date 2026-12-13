import { runFeatures } from "../../Gherkin";
import { SearchEmbedWorld } from "../SearchEmbed/SearchEmbedSteps";
import { searchAuditEmbedSteps } from "./SearchAuditEmbedSteps";

// The audit's scenarios of the embedder, on the embedder world of SearchEmbed (a hashing fake, a window and a batch size set by
// the scenario).
runFeatures({
  dir: import.meta.dir,
  registry: searchAuditEmbedSteps,
  world: () => new SearchEmbedWorld(),
  after: (world) => world.dispose(),
  timeoutMs: 90_000,
});
