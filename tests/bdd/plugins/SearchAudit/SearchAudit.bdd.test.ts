import { runFeatures } from "../../Gherkin";
import { SearchAuditWorld, searchAuditSteps } from "./SearchAuditSteps";

runFeatures({
  dir: import.meta.dir,
  registry: searchAuditSteps,
  world: () => new SearchAuditWorld(),
  after: (world) => world.dispose(),
  timeoutMs: 30_000,
});
