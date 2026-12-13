import { SearchToolsWorld } from "../SearchTools/SearchToolsSteps";
import { liveFixes2Steps } from "./LiveFixes2Steps";
import { runFeatures } from "../../Gherkin";

// Fixes of the Bedrock live round (docs/specs/reports/LIVE_BEDROCK_CHECK.md): one feature per defect, over the search tools' world.
runFeatures({
  dir: import.meta.dir,
  registry: liveFixes2Steps,
  world: () => new SearchToolsWorld(),
  after: (world) => world.dispose(),
  timeoutMs: 30_000,
});
