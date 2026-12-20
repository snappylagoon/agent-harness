import { runFeatures } from "../../Gherkin";
import { SearchEmbedWorld } from "../SearchEmbed/SearchEmbedSteps";
import { searchAuditEmbedSteps } from "./SearchAuditEmbedSteps";

runFeatures({
  dir: import.meta.dir,
  registry: searchAuditEmbedSteps,
  world: () => new SearchEmbedWorld(),
  after: (world) => world.dispose(),
  timeoutMs: 90_000,
});
