import { runFeatures } from "../../Gherkin";
import { SearchLiveWorld, searchLiveSteps } from "./SearchLiveSteps";

const live = process.env["LIVE"] === "1";
if (live) {
  process.env["AWS_PROFILE"] ??= "root-dev";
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
