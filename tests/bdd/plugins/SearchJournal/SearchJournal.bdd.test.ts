import { runFeatures } from "../../Gherkin";
import { SearchJournalWorld, searchJournalSteps } from "./SearchJournalSteps";

runFeatures({
  dir: import.meta.dir,
  registry: searchJournalSteps,
  world: () => new SearchJournalWorld(),
  after: (world) => world.dispose(),
  timeoutMs: 90_000,
});
