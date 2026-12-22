import { describe, expect, test } from "bun:test";

import { z } from "zod";

import { aiMessageExtensions } from "@agent-harness/core/Messages";
import { AiCatalogSelectedExtension, CatalogSkipped } from "@agent-harness/agent/records/Catalog";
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

type Rerank = { readonly scores: readonly number[]; readonly entry?: Record<string, unknown>; readonly options?: Record<string, unknown> };

const hiddenPdf = (tools: string[]) => AiSkillSchema.parse({ ...pdf, hiddenWhenToolsLoaded: tools });

type Options = { mode?: CatalogCheckMode; docs?: CatalogServer["loading"]; skills?: boolean; pdf?: typeof pdf; rerank?: Rerank; select?: Record<string, unknown> };

function world(script: ConstructorParameters<typeof ScriptedGenerator>, options: Options = {}) {
  const generator = new ScriptedGenerator(...script);
  const rerank = options.rerank;
  const requests: RerankRequest[] = [];
  const reranker = {
    async rerank(request: RerankRequest): Promise<RerankResult> {
      requests.push(request);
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
    skills: options.skills === false ? [] : [options.pdf ?? pdf],
    ...(rerank === undefined && options.select !== undefined
      ? { settings: { operations: { catalogue: { options: options.select } } } }
      : rerank === undefined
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
    expect(note).toContain("op `list`");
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

describe("CatalogCheck: a skill hidden while its tools are loaded", () => {
  // notes___add is always loaded in this world; docs___read is on demand (not loaded).
  test("is not a candidate, and the node skips when it is the only one", async () => {
    const w = world([answer("ok")], { docs: MCP_LOADING.Always, pdf: hiddenPdf(["notes___add", "docs___read"]) });
    await ask(w);
    expect(w.generator.calls).toBe(1);
  });

  test("is a candidate while one of its tools is not loaded", async () => {
    const w = world([pick({ skills: ["pdf"] }), answer("ok")], { pdf: hiddenPdf(["notes___add", "docs___read"]) });
    await ask(w);
    expect(notes(w.generator.requests[1] as ChatRequest)).toHaveLength(1);
  });

  test("a skill with no field stays a candidate", async () => {
    const w = world([pick({ skills: ["pdf"] }), answer("ok")], { pdf: hiddenPdf([]) });
    await ask(w);
    expect(notes(w.generator.requests[1] as ChatRequest)).toHaveLength(1);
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

describe("CatalogCheck: skip_when_at_most (3 unloaded entries: docs read, docs write, skill pdf)", () => {
  const selected = (response: AiAgentResponse) => response.context!.messages.flatMap((m) => aiMessageExtensions(m, AiCatalogSelectedExtension));

  test.each([
    { name: "0 never skips", limit: 0, skips: false },
    { name: "below the entry count picks with the model", limit: 2, skips: false },
    { name: "at the entry count skips", limit: 3, skips: true },
    { name: "over the entry count skips", limit: 10, skips: true },
  ])("$name", async ({ limit, skips }) => {
    const w = world(skips ? [answer("ok")] : [pick({ skills: ["pdf"] }), answer("ok")], { select: { skip_when_at_most: limit } });
    const [record] = selected(await ask(w));
    expect(w.generator.calls).toBe(skips ? 1 : 2);
    expect(record?.skipped).toBe(skips ? CatalogSkipped.FewEntries : undefined);
  });

  test("a skip loads every tool and notes every skill, with no model call", async () => {
    const w = world([answer("ok")], { select: { skip_when_at_most: 3 } });
    await ask(w);
    expect(toolNames(w.generator.requests[0] as ChatRequest).filter((name) => name.startsWith("docs___")).sort()).toEqual(["docs___read", "docs___write"]);
    expect(notes(w.generator.requests[0] as ChatRequest)[0]).toContain("- pdf: Read and fill PDF forms");
  });

  test("a skip with nothing unloaded writes no record", async () => {
    const w = world([answer("ok")], { select: { skip_when_at_most: 3 }, docs: MCP_LOADING.Always, skills: false });
    expect(selected(await ask(w))).toEqual([]);
  });
});

describe("CatalogCheck: pick duration", () => {
  test("is set when the model ran, and absent when skipped", async () => {
    const ran = world([pick({}), answer("ok")]);
    const [picked] = (await ask(ran)).context!.messages.flatMap((m) => aiMessageExtensions(m, AiCatalogSelectedExtension));
    expect(picked?.durationMs).toBeGreaterThanOrEqual(0);
    const skipped = world([answer("ok")], { select: { skip_when_at_most: 3 } });
    const [record] = (await ask(skipped)).context!.messages.flatMap((m) => aiMessageExtensions(m, AiCatalogSelectedExtension));
    expect(record?.durationMs).toBeUndefined();
  });
});
