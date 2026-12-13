import { describe, expect, test } from "bun:test";

import { z } from "zod";

import { AiAgent } from "@agent-harness/agent/Agent";
import type { CatalogServer } from "@agent-harness/agent/Catalog";
import { defaultGraph } from "@agent-harness/agent/default/graphs/index";
import { CatalogCheck } from "@agent-harness/agent/default/nodes/Operations";
import { AiSkillSchema } from "@agent-harness/agent/skills/Skill";
import { AiToolAccess } from "@agent-harness/agent/tools/Contract";
import { LocalRuntime } from "@agent-harness/agent/tools/Local";
import { AiToolRouter } from "@agent-harness/agent/tools/Router";
import { aiAgentResponseOutputText } from "@agent-harness/agent/Response";
import type { AiAgentResponse } from "@agent-harness/agent/Response";
import { CATALOG_CHECK, MCP_LOADING } from "@agent-harness/core/CatalogNames";
import type { CatalogCheckMode } from "@agent-harness/core/CatalogNames";
import { ManualClock } from "@agent-harness/core/Clock";
import { AiCallErrorKind } from "@agent-harness/core/Errors";
import { aiCallError } from "@agent-harness/core/generation/index";
import type { ChatRequest } from "@agent-harness/core/converters/Converter";
import { countingIds } from "@agent-harness/core/Ids";
import { ENDPOINT_KINDS } from "@agent-harness/core/operations/Names";
import { rerankExecutor } from "@agent-harness/agent/operations/Rerank";
import type { RerankRequest, RerankResult } from "@agent-harness/openrouter";
import { ScriptedGenerator, answer, chatTexts, chatToolNames } from "./EngineSupport";
import { AT } from "./support";

// The per-request check of the lazy catalog (docs/specs/LAZY_CATALOG_PLAN.md, L2): `op_catalog_select` over what is not loaded.
// One world: an on-demand server (`docs`), an always-on one (`notes`) and one on-demand skill, behind the default graph with the node first.

const READ = AiToolAccess.Read;
const BODY = "SECRET-BODY-OF-THE-PDF-SKILL";
const pdf = AiSkillSchema.parse({
  name: "pdf",
  description: "Read and fill PDF forms",
  whenToUse: "when a PDF comes up",
  template: BODY,
  directory: "/s/pdf",
  loading: "on_demand",
});

const runtime = (...names: string[]): LocalRuntime => {
  const local = new LocalRuntime();
  for (const name of names) {
    local.tool({ name, description: `${name} tool.`, input: z.object({}), access: READ, run: () => `${name} ran` });
  }
  return local;
};

const servers = (loading: CatalogServer["loading"]): CatalogServer[] => [
  { id: "docs", status: "connected", loading, tools: ["read", "write"].map((n) => ({ name: `docs___${n}`, access: READ, description: `${n} tool.` })) },
  { id: "notes", status: "connected", loading: MCP_LOADING.Always, tools: [{ name: "notes___add", access: READ, description: "add tool." }] },
];

/** A reranker that scores the documents of its request in order. */
type Rerank = { readonly scores: readonly number[]; readonly entry?: Record<string, unknown>; readonly options?: Record<string, unknown> };

type Options = { mode?: CatalogCheckMode; docs?: CatalogServer["loading"]; skills?: boolean; rerank?: Rerank };

function world(script: ConstructorParameters<typeof ScriptedGenerator>, options: Options = {}) {
  const generator = new ScriptedGenerator(...script);
  const rerank = options.rerank;
  const requests: RerankRequest[] = [];
  const reranker = {
    async rerank(request: RerankRequest): Promise<RerankResult> {
      requests.push(request);
      // one score per document it is given: a later turn has fewer candidates (a loaded tool is not one)
      const scores = (rerank?.scores ?? []).slice(0, request.documents.length);
      return { model: request.model, provider: "p", results: scores.map((score, index) => ({ index, document: { text: "" }, relevance_score: score })), usage: { total_tokens: 3 } } as RerankResult;
    },
  };
  const agent = new AiAgent("triage", {
    model: "test:m",
    client: generator,
    clock: new ManualClock(AT),
    ids: countingIds("id"),
    tools: new AiToolRouter([
      { name: "docs", runtime: runtime("read", "write") },
      { name: "notes", runtime: runtime("add") },
    ]),
    catalog: { servers: () => servers(options.docs ?? MCP_LOADING.OnDemand) },
    skills: options.skills === false ? [] : [pdf],
    ...(rerank === undefined
      ? {}
      : {
          settings: {
            operations: {
              catalogue: {
                executors: [{ endpoint: ENDPOINT_KINDS.Rerank, model: "ranker", high: 0.8, low: 0.2, ...rerank.entry }, { endpoint: ENDPOINT_KINDS.Chat }],
                ...(rerank.options === undefined ? {} : { options: rerank.options }),
              },
            },
          },
        }),
    graph: defaultGraph().prepend(
      new CatalogCheck({
        mode: options.mode ?? CATALOG_CHECK.Always,
        ...(rerank === undefined ? {} : { executors: { [ENDPOINT_KINDS.Rerank]: rerankExecutor({ client: reranker, redact: null }) } }),
      }),
    ),
  });
  return { agent, generator, requests };
}

const pick = (value: Record<string, unknown>) => answer(JSON.stringify({ skills: [], tools: [], reason: "r", ...value }));
const toolNames = chatToolNames;
const texts = chatTexts;
const notes = (request: ChatRequest): string[] => texts(request).filter((text) => text.includes("Skills that may fit this request"));

async function ask(w: ReturnType<typeof world>, text = "fill the form", previous?: AiAgentResponse): Promise<AiAgentResponse> {
  return await w.agent.request(text, previous === undefined ? {} : { previous });
}

describe("CatalogCheck: when it makes no call", () => {
  test.each([
    { name: "nothing is unloaded", options: { docs: MCP_LOADING.Always, skills: false } },
    { name: "the mode is off", options: { mode: CATALOG_CHECK.Off } },
  ])("$name", async ({ options }) => {
    const w = world([answer("ok")], options);
    await ask(w);
    expect(w.generator.calls).toBe(1);
  });
});

describe("CatalogCheck: tools", () => {
  test.each([
    { name: "a picked tool is offered in the turn's first request", reply: { tools: [{ server: "docs", name: "read" }] }, offered: ["docs___read"] },
    { name: "a name outside the catalog is dropped, the rest kept", reply: { tools: [{ server: "docs", name: "nope" }, { server: "docs", name: "write" }] }, offered: ["docs___write"] },
    { name: "a server outside the catalog is dropped", reply: { tools: [{ server: "ghost", name: "read" }] }, offered: [] },
  ])("$name", async ({ reply, offered }) => {
    const w = world([pick(reply), answer("ok")]);
    await ask(w);
    expect(toolNames(w.generator.requests[1] as ChatRequest).filter((name) => name.startsWith("docs___"))).toEqual([...offered]);
  });

  test("a picked tool stays in the loaded set of the next turn, which picks nothing", async () => {
    const w = world([pick({ tools: [{ server: "docs", name: "read" }] }), answer("one"), pick({}), answer("two")]);
    await ask(w, "go", await ask(w));
    expect(toolNames(w.generator.requests[3] as ChatRequest)).toContain("docs___read");
  });
});

describe("CatalogCheck: skills", () => {
  test("a picked skill adds its name and description, never its body", async () => {
    const w = world([pick({ skills: ["pdf"] }), answer("ok")]);
    await ask(w);
    const [note = ""] = notes(w.generator.requests[1] as ChatRequest);
    expect(note).toContain("- pdf: Read and fill PDF forms when a PDF comes up");
    expect(note).toContain("list_skills");
    expect(texts(w.generator.requests[1] as ChatRequest).join("\n")).not.toContain(BODY);
  });

  test("a name that is not a skill of the catalog adds no note", async () => {
    const w = world([pick({ skills: ["ghost"] }), answer("ok")]);
    await ask(w);
    expect(notes(w.generator.requests[1] as ChatRequest)).toEqual([]);
  });

  test("the same picks as the last turn's are not noted again", async () => {
    const w = world([pick({ skills: ["pdf"] }), answer("one"), pick({ skills: ["pdf"] }), answer("two")]);
    await ask(w, "again", await ask(w));
    expect(notes(w.generator.requests[3] as ChatRequest)).toHaveLength(1);
  });
});

describe("CatalogCheck: a failing call", () => {
  test("does not end the turn: the model answers, and still has load_tools", async () => {
    const failing = aiCallError({ kind: AiCallErrorKind.Transport, code: "down", message: "down", retryable: false });
    const w = world([failing, answer("still answered")]);
    const response = await ask(w);
    expect(aiAgentResponseOutputText(response)).toBe("still answered");
    expect(toolNames(w.generator.requests[1] as ChatRequest)).toContain("load_tools");
  });
});

describe("CatalogCheck: a reranker in front of the LLM", () => {
  // the unloaded candidates, in order: docs___read, docs___write, the pdf skill
  const docs = (request: ChatRequest): string[] => toolNames(request).filter((name) => name.startsWith("docs___"));

  test("a tool scored high is loaded with no LLM call, and the others are dropped", async () => {
    const w = world([answer("ok")], { rerank: { scores: [0.95, 0.05, 0.05] } });
    await ask(w);
    expect(w.generator.calls).toBe(1);
    expect(w.requests).toHaveLength(1);
    expect(docs(w.generator.requests[0] as ChatRequest)).toEqual(["docs___read"]);
  });

  test("everything scored low loads nothing and still makes no LLM call", async () => {
    const w = world([answer("ok")], { rerank: { scores: [0.05, 0.05, 0.05] } });
    await ask(w);
    expect(w.generator.calls).toBe(1);
    expect(docs(w.generator.requests[0] as ChatRequest)).toEqual([]);
  });

  test("a skill scored high is only shown, never loaded", async () => {
    const w = world([answer("ok")], { rerank: { scores: [0.05, 0.05, 0.95] } });
    await ask(w);
    expect(w.generator.calls).toBe(1);
    expect(notes(w.generator.requests[0] as ChatRequest)).toHaveLength(1);
    expect(texts(w.generator.requests[0] as ChatRequest).join("\n")).not.toContain(BODY);
  });

  test("an uncertain candidate goes to the LLM alone, and its pick is added to the reranker's", async () => {
    const w = world([pick({ tools: [{ server: "docs", name: "write" }] }), answer("ok")], { rerank: { scores: [0.95, 0.5, 0.05], entry: { min_confidence: 0.9 } } });
    await ask(w);
    expect(w.generator.calls).toBe(2);
    const asked = texts(w.generator.requests[0] as ChatRequest).join("\n");
    expect(asked).toContain("write tool.");
    expect(asked).not.toContain("read tool.");
    expect(docs(w.generator.requests[1] as ChatRequest).sort()).toEqual(["docs___read", "docs___write"]);
  });

  test("max_picks caps what a reranker loads in a turn, the best scores kept", async () => {
    const w = world([answer("ok")], { rerank: { scores: [0.9, 0.97, 0.05], options: { max_picks: 1 } } });
    await ask(w);
    expect(docs(w.generator.requests[0] as ChatRequest)).toEqual(["docs___write"]);
  });

  test("a picked tool stays loaded for the next turn", async () => {
    const w = world([answer("one"), answer("two")], { rerank: { scores: [0.95, 0.05, 0.05] } });
    await ask(w, "go", await ask(w));
    expect(docs(w.generator.requests[1] as ChatRequest)).toContain("docs___read");
  });
});
