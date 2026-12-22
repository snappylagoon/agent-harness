import { describe, expect, test } from "bun:test";

import { z } from "zod";

import { AiAgent } from "@agent-harness/agent/Agent";
import { defaultGraph } from "@agent-harness/agent/default/graphs/index";
import { Alongside, CatalogCheck, MemoryRecall } from "@agent-harness/agent/default/nodes/Operations";
import type { AiGraph } from "@agent-harness/agent";
import { AiSkillSchema } from "@agent-harness/agent/skills/Skill";
import { AiToolAccess } from "@agent-harness/agent/tools/Contract";
import { LocalRuntime } from "@agent-harness/agent/tools/Local";
import { AiToolRouter } from "@agent-harness/agent/tools/Router";
import { MCP_LOADING } from "@agent-harness/core/CatalogNames";
import { ManualClock } from "@agent-harness/core/Clock";
import { countingIds } from "@agent-harness/core/Ids";
import { SessionConfigSchema } from "@agent-harness/sessions/records/Settings";
import { BEFORE_THE_MODEL, beforeTheModel } from "@agent-harness/sessions/graphs/Compaction";
import { ScriptedGenerator, answer } from "../agent/EngineSupport";
import { AT } from "../agent/support";

const pdf = AiSkillSchema.parse({
  name: "pdf",
  description: "Read and fill PDF forms",
  whenToUse: "when a PDF comes up",
  template: "BODY",
  directory: "/s/pdf",
  loading: "on_demand",
});

const candidates = [
  { id: "f1", kind: "fact", statement: "Billing deploys on Fridays.", relevance: null },
  { id: "f2", kind: "fact", statement: "Billing runs on Fly.", relevance: null },
];

const catalogue = () => new CatalogCheck();
const recall = () => new MemoryRecall({ judge: false });

const sequential = (): AiGraph => defaultGraph().prepend(recall()).prepend(catalogue());
const together = (): AiGraph => defaultGraph().prepend(new Alongside([catalogue(), recall()], { name: BEFORE_THE_MODEL, join: true }));

async function messagesOf(graph: AiGraph): Promise<unknown> {
  const local = new LocalRuntime();
  local.tool({ name: "read", description: "read tool.", input: z.object({}), access: AiToolAccess.Read, run: () => "ran" });
  const agent = new AiAgent("triage", {
    model: "test:m",
    client: new ScriptedGenerator(answer(JSON.stringify({ skills: ["pdf"], tools: [{ server: "docs", name: "read" }], reason: "r" })), answer("done")),
    clock: new ManualClock(AT),
    ids: countingIds("id"),
    tools: new AiToolRouter([{ name: "docs", runtime: local }]),
    catalog: { servers: () => [{ id: "docs", status: "connected", loading: MCP_LOADING.OnDemand, tools: [{ name: "docs___read", access: AiToolAccess.Read, description: "read tool." }] }] },
    skills: [pdf],
    graph,
  });
  const response = await agent.request("fill the form", { recall: { candidates, error: null } });
  const volatile = /^(id|.*Id|.*At|usage|elapsed.*)$/;
  return JSON.parse(JSON.stringify(response.context?.messages ?? null, (key, value) => (volatile.test(key) ? undefined : value)));
}

describe("the catalogue check and the recall run together", () => {
  test("the context is the one the nodes give run one after the other", async () => {
    const expected = await messagesOf(sequential());
    const actual = await messagesOf(together());
    expect(JSON.stringify(expected)).toContain("catalog_selected");
    expect(JSON.stringify(expected)).toContain("memory_recalled");
    expect(actual).toEqual(expected);
  });
});

describe("beforeTheModel", () => {
  const on = { enabled: true };
  const off = { enabled: false };
  const recallOn = { operations: { recall: { enabled: true } } };
  const recallOff = { operations: { recall: { enabled: false } } };
  const names = (config: unknown): string[] => [...beforeTheModel(defaultGraph(), SessionConfigSchema.parse(config)).nodes.keys()];

  test.each([
    ["both on", { catalogue: on, memory: recallOn }, true],
    ["catalogue only", { catalogue: on, memory: recallOff }, false],
    ["recall only", { catalogue: off, memory: recallOn }, false],
    ["both off", { catalogue: off, memory: recallOff }, false],
  ] as const)("%s: the Alongside node is %p", (_name, operations, expected) => {
    expect(names({ operations }).includes(BEFORE_THE_MODEL)).toBe(expected);
  });
});
