import { defaultProvider } from "@aws-sdk/credential-provider-node";
import { beforeAll } from "bun:test";

import { runFeatures } from "./Gherkin";
import { steps } from "./Steps";
import "./SubAgentSteps";
import "./JobSteps";
import { World } from "./World";

const live = process.env["LIVE"] === "1";
const GATE_TAG = "@gate";

if (live) {
  process.env["AWS_PROFILE"] ??= "root-dev";
  process.env["AWS_REGION"] ??= "eu-west-1";
  beforeAll(async () => {
    try {
      await defaultProvider()();
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      throw new Error(`AWS credentials are not usable (${why}). Run: aws sso login --profile ${process.env["AWS_PROFILE"]}`);
    }
  }, 60_000);
}

runFeatures({
  dir: `${import.meta.dir}/features/live`,
  registry: steps,
  world: () => new World(),
  after: async (world) => {
    await world.disposeAsync();
    world.dispose();
  },
  skip: (tags) => (!live ? "set LIVE=1" : tags.includes(GATE_TAG) ? null : "not a gate row"),
  timeoutMs: 240_000,
});
