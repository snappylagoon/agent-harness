import { defaultProvider } from "@aws-sdk/credential-provider-node";
import { afterAll, beforeAll } from "bun:test";

import { runFeatures } from "./Gherkin";
import { startOllama } from "./OllamaServer";
import type { OllamaServer } from "./OllamaServer";
import { steps } from "./Steps";
import "./SubAgentSteps";
import "./JobSteps";
import "./LiveDecisionSteps";
import "./LiveEscalationSteps";
import { World } from "./World";

// Real harnesses on real models: the Claude Code and Pi CLIs, and our own loop, on Bedrock and Ollama.
// Off by default: it spends tokens and needs `aws sso login --profile root-dev` and Ollama installed.
//   LIVE=1 bun test tests/bdd/Live.bdd.test.ts                       everything
//   LIVE=1 FILTER="claude_code" bun test tests/bdd/Live.bdd.test.ts  one harness (a regular expression on the name)
// Give your own Ollama with `OLLAMA_BASE_URL` (its context window must hold a coding CLI's prompt: set the server's
// `OLLAMA_CONTEXT_LENGTH` to 8192); otherwise the suite starts one on port 11500 and stops it at the end.
const live = process.env["LIVE"] === "1";
const WINDOW = 8_192;
let ollama: OllamaServer | null = null;

if (live) {
  process.env["AWS_PROFILE"] ??= "root-dev";
  process.env["AWS_REGION"] ??= "eu-west-1";
  // Our own binding asks for this window itself, on every call.
  process.env["OLLAMA_CONTEXT_LENGTH"] ??= String(WINDOW);
  beforeAll(async () => {
    // Fail at the start, with the fix, instead of an hour in: an SSO token that has expired fails every Bedrock scenario.
    if (process.env["SKIP_AWS"] !== "1") {
      try {
        await defaultProvider()();
      } catch (error) {
        const why = error instanceof Error ? error.message : String(error);
        throw new Error(`AWS credentials are not usable (${why}). Run: aws sso login --profile ${process.env["AWS_PROFILE"]}  (or SKIP_AWS=1 with FILTER="ollama" to leave Bedrock out)`);
      }
    }
    // SKIP_OLLAMA=1: a Bedrock-only run starts no Ollama at all
    if (process.env["OLLAMA_BASE_URL"] === undefined && process.env["SKIP_OLLAMA"] !== "1") {
      ollama = await startOllama(11_500, WINDOW);
      if (ollama === null) {
        throw new Error("the live suite needs Ollama: install it, or set OLLAMA_BASE_URL to a server with an 8192-token window");
      }
      process.env["OLLAMA_BASE_URL"] = ollama.baseUrl;
    }
  }, 60_000);
  afterAll(() => {
    ollama?.stop();
  });
}

runFeatures({
  dir: `${import.meta.dir}/features/live`,
  registry: steps,
  world: () => new World(),
  after: async (world) => {
    await world.disposeAsync();
    world.dispose();
  },
  skip: () => (live ? null : "set LIVE=1"),
  timeoutMs: 240_000,
});
