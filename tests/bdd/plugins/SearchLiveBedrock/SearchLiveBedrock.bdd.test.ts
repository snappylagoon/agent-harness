import { runFeatures } from "../../Gherkin";
import { SearchLiveWorld } from "../SearchLive/SearchLiveSteps";
import { bedrockLiveSteps } from "./SearchLiveBedrockSteps";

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
