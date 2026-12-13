import { runFeatures } from "../../Gherkin";
import { SearchMcpWorld, searchMcpSteps } from "./SearchToolsMcpSteps";

// The four search tools served to a CLI harness over the local MCP endpoint: a stub CLI lists the tools and calls them as a real
// one would, through the endpoint the harness starts for the turn; the calls run in our process with the session's caller.
runFeatures({
  dir: import.meta.dir,
  registry: searchMcpSteps,
  world: () => new SearchMcpWorld(),
  after: (world) => world.dispose(),
  timeoutMs: 90_000,
});
