import { runFeatures } from "../../Gherkin";
import { SearchLiveWorld } from "../SearchLive/SearchLiveSteps";
import { bedrockLiveSteps } from "./SearchLiveBedrockSteps";

// The search tools served to the REAL Claude Code and Codex CLIs on Bedrock models, with Titan embeddings. Off by default: it
// spends tokens (cents).
//   LIVE=1 bun test tests/bdd/plugins/SearchLiveBedrock                     everything
//   LIVE=1 FILTER="codex" bun test tests/bdd/plugins/SearchLiveBedrock      a scenario by name (a regular expression)
// Needs: `aws sso login --profile root-dev`, the `claude` and `codex` CLIs on the path.
const live = process.env["LIVE"] === "1";
if (live) {
  process.env["AWS_PROFILE"] ??= "root-dev";
  process.env["AWS_REGION"] ??= "eu-west-1";
}

runFeatures({
  dir: import.meta.dir,
  registry: bedrockLiveSteps,
  world: () => new SearchLiveWorld(),
  after: (world) => world.dispose(),
  skip: () => (live ? null : "set LIVE=1"),
  timeoutMs: 300_000,
});
