import { defaultProvider } from "@aws-sdk/credential-provider-node";
import { beforeAll } from "bun:test";

import { runFeatures } from "./Gherkin";
import { steps } from "./Steps";
import "./SubAgentSteps";
import "./JobSteps";
import { World } from "./World";

// The golden gate's slice of the live BDD run: only the `@gate` rows (own loop on Bedrock) of the sub_agents and jobs
// features. Every other scenario of `features/live` (other harnesses, Ollama, the other features) is reported skipped.
// Off by default, like Live.bdd.test.ts: it spends tokens and needs `aws sso login --profile apex-dev`. No Ollama is started.
//   LIVE=1 bun test tests/bdd/LiveGate.bdd.test.ts
// The BDD World builds the agent directly and has no host, so the journal verifier is not called here: it runs in the
// host-based golden tests (G20, G21).
const live = process.env["LIVE"] === "1";
const GATE_TAG = "@gate";

if (live) {
  process.env["AWS_PROFILE"] ??= "apex-dev";
  process.env["AWS_REGION"] ??= "eu-west-1";
  beforeAll(async () => {
    // Fail at the start, with the fix: an SSO token that has expired fails every Bedrock scenario.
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
