import { runFeatures } from "../../Gherkin";
import { MemoryWorld, memorySteps } from "./MemorySteps";

// Session memory, end to end and offline: facts a session's turns keep, the embedder that gives them vectors, the recall a later
// turn is given, who may see what, and what forgetting does. Models are scripted, the embedder is a hashing fake. Run on a
// database with `STORAGE_URL=sqlite: bun test ...` or `bun examples/WithPostgres.ts bun test ...`.
runFeatures({
  dir: import.meta.dir,
  registry: memorySteps,
  world: () => new MemoryWorld(),
  after: (world) => world.dispose(),
  timeoutMs: 90_000,
});
