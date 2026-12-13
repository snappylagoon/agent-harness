import { runFeatures } from "../../Gherkin";
import { SearchQueryWorld, searchQuerySteps } from "./SearchQuerySteps";

// Search over session history, and the modes memory search shares with it, end to end on the default storage (a libSQL file per
// scenario; `STORAGE_URL` runs them on another database). The embedder is a hashing fake of 1024 dimensions; vectors are seeded
// straight into the store, because the drain that writes them is another package's.
runFeatures({
  dir: import.meta.dir,
  registry: searchQuerySteps,
  world: () => new SearchQueryWorld(),
  after: (world) => world.dispose(),
  timeoutMs: 30_000,
});
