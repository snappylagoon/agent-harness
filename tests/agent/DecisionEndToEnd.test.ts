import { describe, expect, test } from "bun:test";

import { z } from "zod";

import type { RerankRequest, RerankResult } from "@agent-harness/openrouter";

import { AiAgent } from "@agent-harness/agent/Agent";
import type { CatalogServer } from "@agent-harness/agent/Catalog";
import { Approval } from "@agent-harness/agent/default/nodes/Approval";
import { ASK } from "@agent-harness/agent/default/nodes/Ask";
import { CLOSE } from "@agent-harness/agent/default/nodes/Close";
import { GENERATE } from "@agent-harness/agent/default/nodes/Generate";
import { CatalogCheck } from "@agent-harness/agent/default/nodes/Operations";
import { RUN_TOOLS } from "@agent-harness/agent/default/nodes/RunTools";
import { hasToolCalls } from "@agent-harness/agent/engine/Conditions";
import { AiGraph } from "@agent-harness/agent/engine/Graph";
import { END } from "@agent-harness/agent/engine/Route";
import { to } from "@agent-harness/agent/engine/Transition";
import type { AiAgentEvent } from "@agent-harness/agent/events/Kinds";
import type { ExecutorAnswer, ExecutorCall, IOperationExecutor } from "@agent-harness/agent/operations/Executor";
import { rerankExecutor } from "@agent-harness/agent/operations/Rerank";
import { AiToolAccess } from "@agent-harness/agent/tools/Contract";
import { LocalRuntime } from "@agent-harness/agent/tools/Local";
import { AiToolRouter } from "@agent-harness/agent/tools/Router";
import { CATALOG_CHECK, MCP_LOADING } from "@agent-harness/core/CatalogNames";
import { ManualClock } from "@agent-harness/core/Clock";
import type { ChatRequest } from "@agent-harness/core/converters/Converter";
import { countingIds } from "@agent-harness/core/Ids";
import { ENDPOINT_KINDS, OPERATIONS } from "@agent-harness/core/operations/Names";
import { OperationAttemptStatus, OperationRunStatus } from "@agent-harness/core/operations/Run";
import { ScriptedGenerator, answer, chatToolNames, eventsOf, toolCall } from "./EngineSupport";
import { AT } from "./support";

// A real turn with a fake decision model on `permission.check` and a fake reranker on `catalogue.select`, wired through the nodes'
// `executors`. Two worlds: the entries live (they decide), and the entries in shadow (they are recorded and never decide).

const { Chat, Decision, Rerank } = ENDPOINT_KINDS;
const PERMISSION = OPERATIONS["permission.check"].id;
const CATALOGUE = OPERATIONS["catalogue.select"].id;

const local = (access: AiToolAccess, ...names: string[]): LocalRuntime => {
  const runtime = new LocalRuntime();
  for (const name of names) {
    runtime.tool({ name, description: `${name} tool.`, input: z.object({}), access, run: () => `${name} ran` });
  }
  return runtime;
};
const servers: CatalogServer[] = [
  { id: "docs", status: "connected", loading: MCP_LOADING.OnDemand, tools: ["read", "write"].map((n) => ({ name: `docs___${n}`, access: AiToolAccess.Read, description: `${n} tool.` })) },
  { id: "notes", status: "connected", loading: MCP_LOADING.Always, tools: [{ name: "notes___save", access: AiToolAccess.Write, description: "save tool." }] },
];

/** A reranker that scores the unloaded candidates (docs read, docs write) in order. */
function reranker(scores: readonly number[]) {
  const requests: RerankRequest[] = [];
  return {
    requests,
    async rerank(request: RerankRequest): Promise<RerankResult> {
      requests.push(request);
      return { model: request.model, provider: "p", results: scores.map((score, index) => ({ index, document: { text: "" }, relevance_score: score })), usage: { total_tokens: 3 } } as RerankResult;
    },
  };
}

/** A decision model that says yes with `confidence`, and keeps the calls it was given. */
function decider(confidence: number): IOperationExecutor<never, unknown> & { readonly calls: ExecutorCall<never>[] } {
  const calls: ExecutorCall<never>[] = [];
  return {
    calls,
    async run(call): Promise<ExecutorAnswer<unknown>> {
      calls.push(call);
      return { value: { yes: true, reason: "safe" }, confidence };
    },
  };
}

type World = { readonly shadow: boolean };

async function turnOf(script: ConstructorParameters<typeof ScriptedGenerator>, world: World) {
  const generator = new ScriptedGenerator(...script);
  const ranker = reranker([0.95, 0.05]);
  const fake = decider(0.99);
  const asked: string[] = [];
  const approval = new Approval(null, { executors: { [Decision]: fake } });
  const graph = new AiGraph("test.decisions", {
    entry: GENERATE,
    closer: CLOSE,
    nodes: [
      GENERATE.transitions(to(approval, { when: hasToolCalls(), label: "tools" }), to(END.completed)),
      approval.transitions(to(ASK)),
      ASK.transitions(to(RUN_TOOLS)),
      RUN_TOOLS.transitions(to(GENERATE)),
    ],
  }).prepend(new CatalogCheck({ mode: CATALOG_CHECK.Always, executors: { [Rerank]: rerankExecutor({ client: ranker, redact: null }) } }));
  const shadow = world.shadow ? { shadow: true } : {};
  const agent = new AiAgent("decisions", {
    model: "test:m",
    client: generator,
    clock: new ManualClock(AT),
    ids: countingIds("id"),
    tools: new AiToolRouter([
      { name: "docs", runtime: local(AiToolAccess.Read, "read", "write") },
      { name: "notes", runtime: local(AiToolAccess.Write, "save") },
    ]),
    catalog: { servers: () => servers },
    approver: (async (ask: { id: string }) => {
      asked.push(ask.id);
      return true;
    }) as never,
    settings: {
      permissions: { mode: "auto" },
      operations: {
        catalogue: { executors: [{ endpoint: Rerank, model: "ranker", high: 0.8, low: 0.2, ...shadow }, { endpoint: Chat }] },
        permission: { executors: [{ endpoint: Decision, model: "decider", ...shadow }, { endpoint: Chat }] },
      },
    },
    graph,
  } as never);
  const events: AiAgentEvent[] = [];
  const response = await agent.request("save the note").onEvent((event) => void events.push(event));
  return { response, events, generator, ranker, fake, asked };
}

const operations = (events: readonly AiAgentEvent[]) => [...eventsOf(events, "operation.completed"), ...eventsOf(events, "operation.failed")];
const runOf = (events: readonly AiAgentEvent[], operation: string) => operations(events).find((event) => event.run.operation === operation);
const endpointsOf = (events: readonly AiAgentEvent[], operation: string): [string, string][] =>
  (runOf(events, operation)?.attempts ?? []).map((attempt) => [attempt.endpoint, attempt.status]);
const loaded = (request: ChatRequest | undefined): string[] => chatToolNames(request as ChatRequest).filter((name) => name.startsWith("docs___"));
const automatic = (events: readonly AiAgentEvent[]): [string, boolean][] => eventsOf(events, "tool.approval_accepted").map((event) => [event.decidedBy, event.automatic ?? false]);

describe("a turn with the decision models live", () => {
  test("the reranker loads the tool and the decision model allows the call, with no side call to the LLM", async () => {
    const w = await turnOf([toolCall("notes___save"), answer("Saved.")], { shadow: false });
    // the model's own two calls only
    expect(w.generator.calls).toBe(2);
    expect(w.ranker.requests).toHaveLength(1);
    expect(w.fake.calls).toHaveLength(1);
    expect(loaded(w.generator.requests[0])).toEqual(["docs___read"]);
    expect(w.asked).toEqual([]);
    expect(automatic(w.events)).toEqual([["auto:decider", true]]);
    expect(endpointsOf(w.events, CATALOGUE)).toEqual([[Rerank, OperationAttemptStatus.Ok]]);
    expect(endpointsOf(w.events, PERMISSION)).toEqual([[Decision, OperationAttemptStatus.Ok]]);
    expect(runOf(w.events, PERMISSION)?.run.status).toBe(OperationRunStatus.Ok);
  });
});

describe("a turn with the decision models in shadow", () => {
  test("they are recorded and never decide: the LLM picks the tools and judges the call", async () => {
    const pickWrite = answer(JSON.stringify({ skills: [], tools: [{ server: "docs", name: "write" }], reason: "r" }));
    const yes = answer(JSON.stringify({ answer: "yes", reason: "it is what was asked" }));
    const w = await turnOf([pickWrite, toolCall("notes___save"), yes, answer("Saved.")], { shadow: true });
    // the catalogue pick, the model's call, the permission check, the final answer
    expect(w.generator.calls).toBe(4);
    // the shadow ran beside the live chain
    expect(w.ranker.requests).toHaveLength(1);
    expect(w.fake.calls).toHaveLength(1);
    // the LLM's pick is the loaded set, not the reranker's
    expect(loaded(w.generator.requests[1])).toEqual(["docs___write"]);
    expect(automatic(w.events)).toEqual([["auto:test:m", true]]);
    expect(w.asked).toEqual([]);
    for (const operation of [CATALOGUE, PERMISSION]) {
      const attempts = endpointsOf(w.events, operation);
      expect(attempts.filter(([, status]) => status === OperationAttemptStatus.Shadow)).toHaveLength(1);
      expect(attempts.filter(([, status]) => status === OperationAttemptStatus.Ok)).toEqual([[Chat, OperationAttemptStatus.Ok]]);
    }
  });
});
