import { runFeatures } from "../../Gherkin";
import { SearchToolsWorld, searchToolsSteps } from "./SearchToolsSteps";

// The four search tools (memory_search, memory_read, session_search, session_read) over a store the scenarios seed, called as a
// person of a tenant through the tool runtimes the tools plugin registers. The embedder is a hashing fake. Default storage is a
// libSQL file per scenario (`STORAGE_URL` runs them on another database).
runFeatures({
  dir: import.meta.dir,
  registry: searchToolsSteps,
  world: () => new SearchToolsWorld(),
  after: (world) => world.dispose(),
  timeoutMs: 30_000,
});
