import { expect } from "bun:test";

import { AiCallerSchema } from "@agent-harness/core/Caller";
import { AiMessageSchema } from "@agent-harness/core/Messages";
import {
  AiToolInvocationSchema,
  aiToolListEverything,
  aiToolListOf,
} from "@agent-harness/agent/tools/Contract";
import type { AiToolOutcome, IAiToolRuntime } from "@agent-harness/agent/tools/Contract";
import { OwnerOnly } from "@agent-harness/sessions/Access";
import { MemoryAccessSpecSchema } from "@agent-harness/sessions/MemoryQuery";
import { memorySearchHost } from "@agent-harness/sessions/MemoryQuery";
import { searchTools } from "@agent-harness/sessions/SearchTools";
import { newSessionMemory, newSessionTypeSettings, sessionMessageOf, turnEdgesOf } from "@agent-harness/sessions/records/index";
import { SessionTurnState } from "@agent-harness/sessions/records/index";
import { seedTurn } from "../../../db/support";
import { StepRegistry } from "../../Gherkin";
import { parsed, registerToolResultSteps, resultAt } from "./ToolResultSteps";
import type { Called } from "./ToolResultSteps";
import { SearchQueryWorld, searchQuerySteps, writeTurn } from "../SearchQuery/SearchQuerySteps";

/** A policy that lets people view what the owner-only one does, and read edges and summaries, never whole turns. */
class NoFullReads extends OwnerOnly {
  override canReadFull(): boolean {
    return false;
  }
}

/** The store world of the four tools: sessions, turns, facts as the search scenarios seed them, and the tools called as a person of a tenant. */
export class SearchToolsWorld extends SearchQueryWorld {
  called: Called | null = null;

  /** `$turn_s1_2` is the id of the turn at position 2 of the session `s1`, in anything a feature writes. */
  override fill(text: string): string {
    return super.fill(text.replace(/\$turn_(\w+?)_(\d+)/g, (_whole, name: string, position: string) => this.turnOf(name, Number(position)).id));
  }

  /** The four tools of a tenant, over this world's store, policy and embedding. */
  runtimes(tenant: string): IAiToolRuntime[] {
    const world = this;
    return searchTools({
      open: async () => ({ uow: world.uow, release: async () => undefined }),
      tenant,
      access: MemoryAccessSpecSchema.parse({ scope: world.scope, search: true }),
      host: memorySearchHost({ embedding: world.embedding, client: world.clientOf(), timeout: 5 }),
      policy: world.policy,
      timeoutSeconds: 5,
    });
  }

  scope: Record<string, unknown> = {};

  clientOf(): unknown {
    // the environment's own client: a hashing fake of 1024 dimensions
    return this.env.client;
  }

  async runtimeOf(tenant: string, tool: string): Promise<IAiToolRuntime> {
    for (const runtime of this.runtimes(tenant)) {
      if ((await runtime.tools(aiToolListEverything())).some((spec) => spec.tool.name === tool)) {
        return runtime;
      }
    }
    throw new Error(`no tool ${tool}`);
  }

  async specOf(tenant: string, tool: string): Promise<Record<string, unknown>> {
    const runtime = await this.runtimeOf(tenant, tool);
    const spec = (await runtime.tools(aiToolListEverything())).find((one) => one.tool.name === tool)!;
    return spec.tool.inputSchema as Record<string, unknown>;
  }
}

export const searchToolsSteps = new StepRegistry<SearchToolsWorld>();
searchToolsSteps.use(searchQuerySteps as unknown as StepRegistry<SearchToolsWorld>);
const steps = searchToolsSteps;

// ── what the store holds, beyond the search scenarios' ──

steps.step("the type {string} keeps its facts for their owner", async (world: SearchToolsWorld, type: string) => {
  await world.uow.sessionTypes.addSettings(
    newSessionTypeSettings({
      sessionType: type,
      version: 1,
      config: { operations: { memory: { options: { visibility: "owner" } } } } as never,
      runtime: { graph: "chat", harness: null },
    }),
  );
  await world.uow.commit();
});

steps.step("the access policy forbids reading whole turns", (world: SearchToolsWorld) => {
  world.policy = new NoFullReads();
});

steps.step("the agent may reach only the facts of the agents {string}", (world: SearchToolsWorld, agents: string) => {
  world.scope = { agentRefs: agents.split(",").map((one) => one.trim()) };
});

steps.step(
  "a turn {int} of {string} started at {string} holds {int} messages of {int} characters each",
  async (world: SearchToolsWorld, position: number, name: string, startedAt: string, count: number, size: number) => {
    const texts = Array.from({ length: count }, (_, index) => `${index === 0 ? "ask" : "m"}${index}-`.padEnd(size, "x"));
    await writeTurn(world, position, name, startedAt, texts);
  },
);

steps.step(
  "a turn {int} of {string} started at {string} asks with a picture {string} and is answered {string}",
  async (world: SearchToolsWorld, position: number, name: string, startedAt: string, picture: string, answer: string) => {
    const seeded = world.seeded(name);
    const turn = await seedTurn(world.uow, seeded.session, seeded.timeline, position, {
      tenant: seeded.session.tenant,
      state: SessionTurnState.FinalAnswer,
      startedAt: new Date(startedAt),
    });
    seeded.turns.set(position, turn);
    const asked = AiMessageSchema.parse({
      role: "user",
      id: `${turn.id}-m0`,
      content: [
        { kind: "text", text: "look at this" },
        { kind: "file", mediaType: "image/png", source: { kind: "bytes", data: Buffer.from(picture).toString("base64") }, name: null },
      ],
    });
    const answered = AiMessageSchema.parse({ role: "assistant", id: `${turn.id}-m1`, content: [{ kind: "text", text: answer }] });
    await world.uow.messages.append(sessionMessageOf(turn.id, 0, asked));
    await world.uow.messages.append(sessionMessageOf(turn.id, 1, answered));
    for (const edge of turnEdgesOf(
      { turnId: turn.id, sessionId: seeded.session.id, tenant: seeded.session.tenant },
      { role: "user", messageId: `${turn.id}-m0` },
      { role: "assistant", messageId: `${turn.id}-m1` },
    )) {
      await world.uow.edges.add(edge);
    }
    await world.uow.commit();
  },
);

steps.step("the fact {string} is in the cluster {string}", async (world: SearchToolsWorld, id: string, cluster: string) => {
  const fact = await world.uow.memories.get(id);
  fact!.clusterId = cluster;
  await world.uow.memories.save(fact!);
  await world.uow.commit();
});

steps.step("the fact {string} is superseded by {string}", async (world: SearchToolsWorld, id: string, by: string) => {
  const fact = await world.uow.memories.get(id);
  fact!.supersededBy = by;
  await world.uow.memories.save(fact!);
  await world.uow.commit();
});

steps.step("the fact {string} is an edit of the session {string} written at {string}", async (world: SearchToolsWorld, id: string, name: string, at: string) => {
  const seeded = world.seeded(name);
  const turn = await seedTurn(world.uow, seeded.session, seeded.timeline, 80 + (world.facts += 1), { tenant: seeded.session.tenant, state: SessionTurnState.FinalAnswer });
  const fact = newSessionMemory({
    sessionId: seeded.session.id,
    timelineId: seeded.timeline.id,
    sourceTurnId: turn.id,
    kind: "fact",
    statement: "an edit",
    tenant: seeded.session.tenant,
    agentRef: seeded.session.agentRef,
    sessionType: seeded.session.sessionType,
    ownerId: seeded.session.ownerId,
    origin: "edited",
    createdAt: new Date(at),
  });
  fact.id = id;
  await world.uow.memories.add(fact);
  await world.uow.commit();
});

// ── calling the tools ──

steps.step("{string} of tenant {string} calls {string} with", async (world: SearchToolsWorld, person: string, tenant: string, tool: string, text: string) => {
  const runtime = await world.runtimeOf(tenant, tool);
  const input = JSON.parse(world.fill(text)) as Record<string, unknown>;
  const outcome = await runtime.invoke(
    AiToolInvocationSchema.parse({
      callId: crypto.randomUUID(),
      tool,
      input,
      enabled: aiToolListOf([tool]),
      caller: AiCallerSchema.parse({ id: person }),
    }),
  );
  const json = outcome.kind === "completed" ? parsed(outcome.output) : null;
  world.called = { outcome, json };
  // a page's cursor is `$cursor` in the next call
  const next = (json as { next_cursor?: unknown } | null)?.next_cursor;
  if (typeof next === "string") {
    world.names.set("cursor", next);
  }
});

registerToolResultSteps(steps);

steps.step("every text of the result is at most {int} characters in all", (world: SearchToolsWorld, limit: number) => {
  const turns = resultAt(world, "turns") as { messages?: { parts: { text?: string }[] }[] }[];
  const total = turns.flatMap((turn) => turn.messages ?? []).flatMap((message) => message.parts).reduce((sum, part) => sum + (part.text?.length ?? 0), 0);
  expect(total).toBeLessThanOrEqual(limit);
});

// ── schemas ──

steps.step("the tool {string} of tenant {string} has the arguments {string}", async (world: SearchToolsWorld, tool: string, tenant: string, names: string) => {
  const properties = (await world.specOf(tenant, tool))["properties"] as Record<string, unknown>;
  expect(Object.keys(properties).sort().join(", ")).toBe(names.split(",").map((one) => one.trim()).sort().join(", "));
});

steps.step("no tool of tenant {string} has an argument for a tenant or a caller", async (world: SearchToolsWorld, tenant: string) => {
  for (const tool of ["memory_search", "memory_read", "session_search", "session_read"]) {
    const names = Object.keys((await world.specOf(tenant, tool))["properties"] as Record<string, unknown>);
    expect(names.filter((name) => /tenant|caller|owner$|user/.test(name))).toEqual([]);
  }
});
