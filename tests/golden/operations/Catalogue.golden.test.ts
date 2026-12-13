import { goldenLabel } from "../support/Titles";
import { afterAll, expect } from "bun:test";
import { z } from "zod";

import { AiAgent } from "@agent-harness/agent/Agent";
import type { CatalogServer } from "@agent-harness/agent/Catalog";
import { defaultGraph } from "@agent-harness/agent/default/graphs/index";
import { CatalogCheck } from "@agent-harness/agent/default/nodes/Operations";
import { AiAgentEventKind } from "@agent-harness/agent/events/Kinds";
import { AiTurnOutcome } from "@agent-harness/agent/records/Outcome";
import { AiSkillSchema } from "@agent-harness/agent/skills/Skill";
import { AiToolAccess } from "@agent-harness/agent/tools/Contract";
import { LocalRuntime } from "@agent-harness/agent/tools/Local";
import { AiToolRouter, SEPARATOR } from "@agent-harness/agent/tools/Router";
import { CATALOG_CHECK, MCP_LOADING } from "@agent-harness/core/CatalogNames";
import type { AiClient } from "@agent-harness/core/Client";
import { ENDPOINT_KINDS, OPERATIONS } from "@agent-harness/core/operations/Names";
import { OperationRunStatus } from "@agent-harness/core/operations/Run";
import { SessionTurnState } from "@agent-harness/sessions/records/Turn";

import { defineManifest } from "../support/Manifest";
import { BEDROCK_MODELS } from "../support/Settings";
import { openAgentHost } from "./AgentHost";
import { GOLDEN_TIMEOUT_MS, ask, configureSessionType, liveDescribe, liveTest, logUsage, settleRuns, verify } from "./Support";
import type { GoldenHost } from "./Support";

// G07 (plan section 2): catalogue.select on Bedrock over a lazy catalogue: five on-demand skills and the tools of two on-demand servers, none loaded.
// The check runs first in each turn (a CatalogCheck node before the default graph), on the chain decision then chat. The tools are local functions
// behind the agent's catalog (the stdio fixture of tests/mcp has three generic tools: too little to tell a pick from a guess). The turn's own model
// calls are recorded through a wrapper of the real client, to see which tools the next model call is offered. Structure only, never wording.
const SELECT = OPERATIONS["catalogue.select"].id;
const { Rerank, Decision, Chat } = ENDPOINT_KINDS;
// the decision endpoint does not run catalogue.select (a decision model answers typed questions), so the chain is the chat model alone; `max_picks` caps
// a reranker's picks only (docs/DECISION_MODELS.md), and no Bedrock model of the catalogue reranks, so the cap is not a live case
const SELECT_CHAIN = [{ endpoint: Chat, model: BEDROCK_MODELS.Haiku55 }];
const CHAIN_ORDER: readonly string[] = [Rerank, Decision, Chat];

const SKILLS = [
  ["pdf-forms", "Read and fill in PDF forms"],
  ["spreadsheet-pivots", "Build pivot tables in spreadsheets"],
  ["git-bisect", "Find the commit that broke a test with git bisect"],
  ["sql-tuning", "Tune slow SQL queries with indexes"],
  ["image-resize", "Resize and compress images"],
].map(([name, description]) => AiSkillSchema.parse({ name, description, whenToUse: description, template: `body of ${name}`, directory: `/s/${name}`, loading: "on_demand" }));

const TOOLS = {
  weather: [["forecast", "Weather forecast for a city and day"]],
  billing: [
    ["invoice_lookup", "Look up an invoice by number"],
    ["refund_issue", "Issue a refund for an order"],
  ],
} as const;

const servers = (): CatalogServer[] =>
  Object.entries(TOOLS).map(([id, tools]) => ({
    id,
    status: "connected",
    loading: MCP_LOADING.OnDemand,
    tools: tools.map(([name, description]) => ({ name: `${id}${SEPARATOR}${name}`, access: AiToolAccess.Read, description })),
  }));

function runtimeOf(tools: readonly (readonly [string, string])[]): LocalRuntime {
  const local = new LocalRuntime();
  for (const [name, description] of tools) {
    local.tool({ name, description, input: z.object({}), access: AiToolAccess.Read, run: () => `${name} ran` });
  }
  return local;
}

type Case = {
  readonly name: string;
  readonly message: string;
  /** What the run must hold: the skills and the tools (`server___name`) picked. */
  readonly expect: { readonly skills?: readonly string[]; readonly tools?: readonly string[]; readonly none?: boolean };
};

const CASES: readonly Case[] = [
  { name: "a prompt that needs one skill picks it", message: "I need to fill in a PDF form for my tax return.", expect: { skills: ["pdf-forms"] } },
  { name: "a prompt that needs one tool picks it and the next model call is offered it", message: "What is the weather forecast for Porto tomorrow?", expect: { tools: [`weather${SEPARATOR}forecast`] } },
  { name: "a prompt that needs nothing picks nothing", message: "Say hello.", expect: { none: true } },
];

export const manifest = defineManifest({
  id: "G07",
  tier: "live",
  cost: "cents",
  events: [
    { kind: AiAgentEventKind.TurnEnded, min: CASES.length, where: { field: "state", value: AiTurnOutcome.Completed } },
    { kind: AiAgentEventKind.OperationCompleted, min: CASES.length },
  ],
  runs: [{ operation: SELECT, status: OperationRunStatus.Ok, min: CASES.length }],
});

type Requests = { readonly tools: string[][] };
type World = { readonly golden: GoldenHost; readonly requests: Requests; readonly sessions: string[] };
let world: World | null = null;

afterAll(async () => {
  await world?.golden.dispose();
});

/** The real client, with the tool names of every chat request that offers tools (the turn's own calls) kept. */
function recording(client: AiClient, requests: Requests): AiClient {
  const keep = (request: { readonly tools?: readonly unknown[] | null }): void => {
    if ((request.tools?.length ?? 0) > 0) {
      requests.tools.push((request.tools ?? []).map((one) => (one as { function: { name: string } }).function.name));
    }
  };
  return new Proxy(client, {
    get(target, property) {
      const value = Reflect.get(target, property, target) as unknown;
      if ((property === "generate" || property === "stream") && typeof value === "function") {
        return (request: Parameters<AiClient["generate"]>[0], ...rest: unknown[]) => {
          keep(request);
          return (value as (...args: unknown[]) => unknown).call(target, request, ...rest);
        };
      }
      return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
  });
}

async function open(): Promise<World> {
  if (world === null) {
    const requests: Requests = { tools: [] };
    const golden = await openAgentHost({
      id: manifest.id,
      agent: ({ client, commit }) =>
        new AiAgent("worker", {
          model: BEDROCK_MODELS.Haiku45,
          client: recording(client, requests),
          instructions: "Answer in one short sentence. Use a tool only when you must.",
          tools: new AiToolRouter(Object.entries(TOOLS).map(([name, tools]) => ({ name, runtime: runtimeOf(tools) }))) as never,
          catalog: { servers },
          skills: SKILLS,
          settings: { generation: { text: { maxOutputTokens: 200 } } } as never,
          graph: defaultGraph().prepend(new CatalogCheck({ mode: CATALOG_CHECK.Always })),
        }).withCommit(commit),
    });
    world = { golden, requests, sessions: [] };
  }
  return world;
}

/** The attempts of the chain are in its order (rerank, decision, chat): each endpoint's place never goes down. */
function inChainOrder(endpoints: readonly string[]): boolean {
  const places = endpoints.map((endpoint) => CHAIN_ORDER.indexOf(endpoint));
  return places.every((place, at) => place >= 0 && (at === 0 || place >= (places[at - 1] ?? 0)));
}

liveDescribe(goldenLabel("G07"), () => {
  for (const one of CASES) {
    liveTest(
      one.name,
      async () => {
        const w = await open();
        const { golden } = w;
        await configureSessionType(golden, { catalogue: { enabled: true, executors: SELECT_CHAIN } });
        const { session } = await golden.host.createSession({ caller: golden.caller });
        w.sessions.push(session.id);
        const before = w.requests.tools.length;
        const turn = await ask(golden, session.id, one.message);
        expect(turn.state).toBe(SessionTurnState.FinalAnswer);
        const [run] = await settleRuns(golden, session.id, SELECT);
        expect(run?.status).toBe(OperationRunStatus.Ok);
        expect(inChainOrder((run?.attempts ?? []).map((attempt) => attempt.endpoint))).toBe(true);
        const result = run?.result as { skills: string[]; tools: { server: string; name: string }[] };
        const tools = result.tools.map((pick) => `${pick.server}${SEPARATOR}${pick.name}`);
        for (const skill of one.expect.skills ?? []) {
          expect(result.skills).toContain(skill);
        }
        if (one.expect.none === true) {
          expect([...result.skills, ...tools]).toEqual([]);
        }
        // the picked tools are in the next model call: the turn's last own call is offered them
        const offered = w.requests.tools.slice(before).at(-1) ?? [];
        for (const name of one.expect.tools ?? []) {
          expect(tools).toContain(name);
          expect(offered).toContain(name);
        }
        for (const name of tools) {
          expect(offered).toContain(name);
        }
      },
      GOLDEN_TIMEOUT_MS,
    );
  }

  liveTest(
    "the journal of the catalogue runs is clean",
    async () => {
      const w = await open();
      expect(w.sessions).toHaveLength(CASES.length);
      await verify(w.golden, w.sessions, manifest);
      await logUsage(w.golden, manifest, "catalogue.select table", w.sessions);
    },
    GOLDEN_TIMEOUT_MS,
  );
});
