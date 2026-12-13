import { runFeatures } from "../../Gherkin";
import { SearchJournalWorld, searchJournalSteps } from "./SearchJournalSteps";

// What a session writes for search, end to end and offline: a turn's edges and the queue that embeds them, and the turn summary an
// opted-in session type has made after each answer. Models are scripted; nothing here embeds. Run on a database with
// `STORAGE_URL=sqlite: bun test ...` or `bun examples/WithPostgres.ts bun test ...`.
runFeatures({
  dir: import.meta.dir,
  registry: searchJournalSteps,
  world: () => new SearchJournalWorld(),
  after: (world) => world.dispose(),
  timeoutMs: 90_000,
});
