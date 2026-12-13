import { runFeatures } from "../../Gherkin";
import { SearchLiveWorld, searchLiveSteps } from "./SearchLiveSteps";

// The four search tools served to the REAL Claude Code and Codex CLIs over the local MCP endpoint, on real models
// (Ollama, Bedrock) with real embeddings. Off by default: it spends tokens.
//   LIVE=1 bun test tests/bdd/plugins/SearchLive                        everything
//   LIVE=1 FILTER="ollama" bun test tests/bdd/plugins/SearchLive        a scenario by name (a regular expression)
// Needs: the `claude` (and `codex`) CLI on the path, Ollama with qwen3.5:4b and nomic-embed-text, and for the Bedrock
// scenarios `aws sso login --profile apex-dev`. Set OLLAMA_CONTEXT_LENGTH=8192 for the coding CLIs' prompts.
const live = process.env["LIVE"] === "1";
if (live) {
  process.env["AWS_PROFILE"] ??= "apex-dev";
  process.env["AWS_REGION"] ??= "eu-west-1";
  process.env["OLLAMA_CONTEXT_LENGTH"] ??= "8192";
}

runFeatures({
  dir: import.meta.dir,
  registry: searchLiveSteps,
  world: () => new SearchLiveWorld(),
  after: (world) => world.dispose(),
  skip: () => (live ? null : "set LIVE=1"),
  timeoutMs: 300_000,
});
