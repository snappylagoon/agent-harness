import { expect } from "bun:test";
import { resolve } from "node:path";

import { aiAgentResponseOutputText } from "@agent-harness/agent/Response";
import { drainEmbeddings } from "@agent-harness/sessions/services/SessionEmbedding";
import { StepRegistry } from "../../Gherkin";
import { SearchMcpWorld, searchMcpSteps } from "../SearchToolsMcp/SearchToolsMcpSteps";

const REPO = resolve(import.meta.dir, "../../../..").replaceAll("\\", "/");

/** A deployment on real models and a real CLI: the real providers, the real CLI row, and the real search tools. */
export class SearchLiveWorld extends SearchMcpWorld {
  /** The tool calls the turn made, as the events saw them: name and input, then what came back. */
  calls(): { name: string; input: unknown; result: string; error: boolean }[] {
    const found: { name: string; input: unknown; result: string; error: boolean }[] = [];
    for (const event of this.agentEvents as unknown as { kind: string; call?: { name: string; input?: unknown; output?: unknown; state?: string }; result?: unknown }[]) {
      if (event.kind === "tool.started" && event.call !== undefined) {
        found.push({ name: event.call.name, input: event.call.input, result: "", error: false });
      }
      if (event.kind === "tool.result" && event.call !== undefined) {
        const last = [...found].reverse().find((one) => one.name === event.call!.name && one.result === "");
        const text = JSON.stringify((event.call as { result?: unknown; error?: unknown }).result ?? (event.call as { error?: unknown }).error ?? "").slice(0, 700);
        if (last !== undefined) {
          last.result = text;
          last.error = event.call.state === "error";
        } else {
          found.push({ name: event.call.name, input: event.call.input, result: text, error: event.call.state === "error" });
        }
      }
    }
    return found;
  }

  finalAnswer(): string {
    const last = this.outputs[this.outputs.length - 1];
    return last === undefined ? "" : (aiAgentResponseOutputText(last.response) ?? "");
  }
}

export const searchLiveSteps = new StepRegistry<SearchLiveWorld>();
searchLiveSteps.use(searchMcpSteps as unknown as StepRegistry<SearchLiveWorld>);
const steps = searchLiveSteps;

steps.step("the real providers are mounted", (world: SearchLiveWorld) => {
  world.extraRows.push(
    { id: "models", module: `${REPO}/packages/plugin-models/src/Catalogue.ts`, options: { labs: `${REPO}/tests/fixtures/model-catalogue/bedrock-model_labs.yaml`, providers: `${REPO}/tests/fixtures/model-catalogue/bedrock-model_providers.yaml` } },
    { id: "bedrock", module: `${REPO}/packages/plugin-providers/src/Bedrock.ts`, options: {} },
    { id: "ollama", module: `${REPO}/packages/plugin-providers/src/Ollama.ts`, options: {} },
  );
});

// `registryAgent` now forwards the agent's model to the CLI harness; `defaults.model` on the row is kept as the fallback for a harness asked for with none.
steps.step("the real {word} CLI is the harness {string} on the model {string}", (world: SearchLiveWorld, cli: string, id: string, model: string) => {
  const module = cli === "codex" ? "Codex.ts" : "ClaudeCode.ts";
  world.extraRows.push({ id, module: `${REPO}/packages/plugin-harnesses/src/${module}`, options: { defaults: { model } } });
});

steps.step("the earlier sessions are indexed and embedded", async (world: SearchLiveWorld) => {
  const embedding = world.embedding;
  if (embedding === null) {
    throw new Error("no embedder: add 'the memory embedder is \"<provider:model>\"'");
  }
  // the turns ended with the embedding seam set, so their edges were queued: the drain embeds
  const drained = await drainEmbeddings(world.sessionEnv, embedding);
  console.info("live: drain", JSON.stringify({ ...drained, byKind: undefined }));
  expect(drained.givenUp).toBe(0);
});

steps.step("the final answer says {string}", (world: SearchLiveWorld, text: string) => {
  expect(world.finalAnswer().toLowerCase(), world.finalAnswer()).toContain(text.toLowerCase());
});

steps.step("the turn's tool calls are printed", (world: SearchLiveWorld) => {
  console.info("live: tool calls", JSON.stringify(world.calls(), null, 1));
  console.info("live: answer", world.finalAnswer());
});

steps.step("the CLI made a call to a search tool", (world: SearchLiveWorld) => {
  const names = world.calls().map((one) => one.name);
  expect(names.some((name) => /^(memory|session_search|session_read)$/.test(name)), names.join(",")).toBe(true);
});

steps.step("the model calls of the turn are printed", (world: SearchLiveWorld) => {
  const events = world.agentEvents as unknown as { kind: string; address?: string | null; generation?: { usage?: unknown; stopReason?: string } }[];
  const generated = events.filter((event) => event.kind === "model.generated").map((event) => ({ address: event.address, stop: event.generation?.stopReason, usage: event.generation?.usage }));
  console.info("live: model calls", JSON.stringify(generated), "event kinds", JSON.stringify([...new Set(events.map((event) => event.kind))]));
});
