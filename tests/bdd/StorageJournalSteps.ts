import { expect, spyOn } from "bun:test";

import { AiMessageAppendedEvent } from "@agent-harness/agent/events/Kinds";
import { AiTitledExtension, stepMessage } from "@agent-harness/agent/records/Messages";
import { OPERATIONS } from "@agent-harness/core";
import { AiRole, aiMessageFromText } from "@agent-harness/core/Messages";
import type { AiMessage } from "@agent-harness/core/Messages";
import { SessionJournal, newJournalPolicy } from "@agent-harness/sessions/Journal";
import { SessionTurnState, sessionTurnStateSuspended, SummaryTrigger, newSessionSummary, newSessionTurnSummary, newSessionVector, TurnEdgeKind, edgeOwnerId } from "@agent-harness/sessions/records/index";
import type { SessionTurnEdge } from "@agent-harness/sessions/records/index";
import type { ISessionUnitOfWork } from "@agent-harness/sessions/repositories/UnitOfWork";
import { STORED_MARKER } from "@agent-harness/core/Truncate";
import { boundedDetail } from "@agent-harness/sessions/TurnCause";
import { writeTurnEdges } from "@agent-harness/sessions/TurnEdges";
import { inUnit, type Store, storeOf } from "./StorageSteps";
import { steps } from "./Steps";
import { moveTurnTo } from "./TurnMoves";
import { made, runEvent } from "../sessions/RunSupport";
import type { World } from "./World";

// The journal's writes for search, over every database: a real `SessionJournal` on a real unit of work writes a turn's edges and
// queues them (and a turn summary) for embedding, the turn's end rewrites the last edge. Messages are stored as the loop stores them, so what an edge points at is read back from the table.

type Opened = {
  uow: ISessionUnitOfWork;
  journal: SessionJournal;
  seq: number;
};

type State = {
  opened: Opened | null;
  model: string | null;
  /** The ids of the messages a scenario wrote, by text: what an edge must not hold. */
  texts: string[];
};

const states = new WeakMap<World, State>();

function stateOf(world: World): State {
  let state = states.get(world);
  if (state === undefined) {
    state = { opened: null, model: null, texts: [] };
    states.set(world, state);
  }
  return state;
}

const turnOf = (store: Store) => ({ turnId: store.turn!.id, sessionId: store.session!.id, tenant: store.session!.tenant });

async function openJournal(
  world: World,
  options: { model?: string | null; summaries?: boolean; hide?: string | null; screen?: boolean; throws?: boolean },
): Promise<void> {
  const store = storeOf(world);
  const state = stateOf(world);
  const uow = await store.first.unitOfWork();
  const session = (await uow.sessions.get(store.session!.id))!;
  const turn = (await uow.turns.get(store.turn!.id))!;
  const hide = options.hide ?? null;
  const policy = newJournalPolicy({ timelineId: session.activeTimelineId, turnSummary: options.summaries === true });
  state.model = options.model ?? null;
  state.opened = {
    uow,
    seq: state.opened?.seq ?? 0,
    journal: new SessionJournal(uow, session, turn, policy, {
      edges: true,
      embeddingModel: options.model ?? null,
      screen:
        options.screen === false
          ? null
          : options.throws === true
            ? () => {
                throw new Error("the screen is down");
              }
            : (text: string) => (hide === null ? text : text.replaceAll(hide, "[hidden]")),
    }),
  };
}

steps.step("a journal of the turn is opened", async (world: World) => {
  await openJournal(world, {});
});

steps.step("a journal of the turn is opened with the search model {string}", async (world: World, model: string) => {
  await openJournal(world, { model });
});

steps.step("a journal of the turn that keeps its summary is opened, its screen hiding {string}", async (world: World, hide: string) => {
  await openJournal(world, { summaries: true, hide });
});

steps.step("a journal of the turn that keeps its summary is opened with a screen hiding {string}", async (world: World, hide: string) => {
  await openJournal(world, { summaries: true, hide });
});

steps.step("a journal of the turn that keeps its summary is opened with the search model {string}", async (world: World, model: string) => {
  await openJournal(world, { summaries: true, model });
});

const warned = new WeakMap<World, { readonly mock: { readonly calls: readonly (readonly unknown[])[] }; mockRestore(): void }>();

steps.step("a journal of the turn that keeps its summary is opened, its screen failing", async (world: World) => {
  const warn = spyOn(console, "warn").mockImplementation(() => undefined);
  warned.set(world, warn);
  await openJournal(world, { summaries: true, throws: true });
});

steps.step("a journal of the turn that keeps its summary is opened with no screen", async (world: World) => {
  await openJournal(world, { summaries: true, screen: false });
});

type Scripted = { id: string; role: string; text?: string; tool?: string };

function messageOf(item: Scripted): AiMessage {
  const text = item.text ?? "";
  if (item.role === "step") {
    return stepMessage(
      [AiTitledExtension.schema.parse({ node: OPERATIONS["title.generate"].id, text: item.text ?? "a title", address: "fake:m", usage: { inputTokens: 0, outputTokens: 0 } })],
      { id: item.id },
    );
  }
  if (item.role === "tool") {
    return { ...aiMessageFromText(AiRole.USER, "x", { id: item.id }), role: AiRole.TOOL, content: [{ kind: "tool_result", toolUseId: `use-${item.id}`, output: text, isError: false }] } as AiMessage;
  }
  if (item.tool !== undefined) {
    const parts = [...(text === "" ? [] : [{ kind: "text", text }]), { kind: "tool_use", toolUseId: `use-${item.id}`, name: item.tool, input: {} }];
    return { ...aiMessageFromText(AiRole.ASSISTANT, "x", { id: item.id }), content: parts } as AiMessage;
  }
  return aiMessageFromText(item.role === "assistant" ? AiRole.ASSISTANT : AiRole.USER, text, { id: item.id });
}

async function commitMessage(world: World, message: AiMessage): Promise<void> {
  const store = storeOf(world);
  const open = stateOf(world).opened;
  if (open === null) {
    throw new Error("no journal: add 'a journal of the turn is opened'");
  }
  open.seq += 1;
  await open.journal.commit(
    AiMessageAppendedEvent.schema.parse({
      id: `${store.turn!.id}:${open.seq}`,
      agentId: "agent",
      turnId: store.turn!.id,
      seq: open.seq,
      at: new Date(Date.UTC(2026, 0, 1, 12, 0, open.seq)),
      message,
      index: 0,
      producedBy: "request",
    }),
  );
}

steps.step("the journal commits:", async (world: World, yaml: string) => {
  const items = Bun.YAML.parse(yaml) as Scripted[];
  for (const item of items) {
    if (item.text !== undefined && item.text !== "") {
      stateOf(world).texts.push(item.text);
    }
    await commitMessage(world, messageOf(item));
  }
});

/** The `summaries.turn` run the journal is handed (as the graph's node or a harness's afterwards path makes it): the journal projects it. */
async function commitTurnSummaryRun(world: World, text: string): Promise<void> {
  const store = storeOf(world);
  const open = stateOf(world).opened;
  if (open === null) {
    throw new Error("no journal: add 'a journal of the turn is opened'");
  }
  const session = (await open.uow.sessions.get(store.session!.id))!;
  const where = { session: store.session!, timeline: { id: session.activeTimelineId! }, turn: store.turn! };
  await open.journal.handle(runEvent(where, OPERATIONS["summaries.turn"].id, { ...made.turnSummary(text), address: "summarizer:scripted" }).event);
}

steps.step("the journal commits the turn summary {string}", async (world: World, text: string) => {
  await commitTurnSummaryRun(world, text);
});

/** Multi-byte text of an exact length: whole units of "a", "ñ", a CJK character, an emoji (a surrogate pair) and a space, then "x" for the rest. */
export function longText(length: number): string {
  const unit = "añ界😀 ";
  let text = "";
  while (text.length + unit.length <= length) {
    text += unit;
  }
  return text + "x".repeat(length - text.length);
}

steps.step("the journal commits a turn summary of {int} characters", async (world: World, length: number) => {
  await commitTurnSummaryRun(world, longText(length));
});

steps.step("the turn ends as {string} and its edges are written", async (world: World, state: string) => {
  const store = storeOf(world);
  const open = stateOf(world).opened;
  await inUnit(store, async (uow) => {
    await moveTurnTo(uow, store.turn!.id, state as SessionTurnState);
    await writeTurnEdges(uow, turnOf(store), stateOf(world).model);
  });
  void open;
});

steps.step("the turn waits as {string}", async (world: World, state: string) => {
  const store = storeOf(world);
  await inUnit(store, async (uow) => {
    await moveTurnTo(uow, store.turn!.id, state as SessionTurnState);
  });
});

steps.step("the turn is taken up again by a new journal", async (world: World) => {
  const state = stateOf(world);
  const seq = state.opened?.seq ?? 0;
  // as the engine does: what arrived is handed to the waiting turn, a worker claims it, and a new run holds it again
  await inUnit(storeOf(world), async (uow) => {
    const waiting = (await uow.turns.get(storeOf(world).turn!.id))!;
    if (sessionTurnStateSuspended(waiting.state)) {
      expect(await uow.turns.resolve(waiting.id, [], new Date())).toBe(true);
      expect(await uow.turns.claim(waiting.id, "steps", new Date())).toBe(true);
    }
  });
  await openJournal(world, { model: state.model });
  state.opened!.seq = seq;
});

// ── what the edges say ──

async function edgesOfTurn(world: World): Promise<readonly SessionTurnEdge[]> {
  const store = storeOf(world);
  return await inUnit(store, async (uow) => await uow.edges.ofTurn(store.turn!.id));
}

const flat = (items: readonly { readonly edge: string; readonly messageId: string }[]): string => items.map((one) => `${one.edge}:${one.messageId}`).join(", ");

steps.step("the edges of the turn are {string}", async (world: World, expected: string) => {
  expect(flat(await edgesOfTurn(world))).toBe(expected);
});

steps.step("the last edge of the turn points at a message of the role {string}", async (world: World, role: string) => {
  const last = (await edgesOfTurn(world)).find((edge) => edge.edge === TurnEdgeKind.Last);
  expect(last, "the turn has no last edge").toBeDefined();
  expect(last!.role).toBe(role);
});

steps.step("no edge of the turn holds any text of its messages", async (world: World) => {
  const edges = await edgesOfTurn(world);
  expect(edges.length).toBeGreaterThan(0);
  for (const edge of edges) {
    expect(Object.keys(edge).sort()).toEqual(["edge", "messageId", "role", "sessionId", "tenant", "turnId"]);
    for (const text of stateOf(world).texts) {
      expect(JSON.stringify(edge)).not.toContain(text);
    }
  }
});

steps.step("every edge of the turn carries its tenant and its session", async (world: World) => {
  const store = storeOf(world);
  const edges = await edgesOfTurn(world);
  expect(edges.length).toBeGreaterThan(0);
  for (const edge of edges) {
    expect(edge.tenant).toBe(store.session!.tenant);
    expect(edge.sessionId).toBe(store.session!.id);
    expect(edge.turnId).toBe(store.turn!.id);
  }
});

// ── the queue ──

steps.step("the embedding jobs of the turn's edges are {string}", async (world: World, expected: string) => {
  const store = storeOf(world);
  const found: string[] = [];
  for (const edge of [TurnEdgeKind.First, TurnEdgeKind.Last]) {
    const job = await inUnit(store, async (uow) => await uow.embeddingJobs.get("edge", edgeOwnerId(store.turn!.id, edge)));
    if (job !== null) {
      expect(job.tenant).toBe(store.session!.tenant);
      expect(job.state).toBe("pending");
      found.push(`${edge}:${job.model}`);
    }
  }
  expect(found.join(", ")).toBe(expected);
});

steps.step("the turn has no embedding job at all", async (world: World) => {
  const store = storeOf(world);
  const counts = await inUnit(store, async (uow) => await uow.embeddingJobs.statusCounts(store.session!.tenant));
  expect(counts.pending + counts.done + counts.given_up).toBe(0);
});

steps.step("the turn has no vector", async (world: World) => {
  const store = storeOf(world);
  for (const edge of [TurnEdgeKind.First, TurnEdgeKind.Last]) {
    expect(await inUnit(store, async (uow) => await uow.vectors.ofOwner("edge", edgeOwnerId(store.turn!.id, edge)))).toHaveLength(0);
  }
});

steps.step("the last edge of the turn has been embedded", async (world: World) => {
  const store = storeOf(world);
  await inUnit(store, async (uow) => {
    await uow.vectors.write(
      newSessionVector({ ownerKind: "edge", ownerId: edgeOwnerId(store.turn!.id, TurnEdgeKind.Last), tenant: store.session!.tenant, sessionId: store.session!.id, model: "fake:embed", vector: [1, 0, 0], embeddedAt: new Date() }),
    );
    await uow.embeddingJobs.markDone("edge", edgeOwnerId(store.turn!.id, TurnEdgeKind.Last));
  });
});

steps.step("the last edge of the turn has {int} vectors", async (world: World, count: number) => {
  const store = storeOf(world);
  expect(await inUnit(store, async (uow) => await uow.vectors.ofOwner("edge", edgeOwnerId(store.turn!.id, TurnEdgeKind.Last)))).toHaveLength(count);
});

steps.step("the first edge of the turn has {int} vectors", async (world: World, count: number) => {
  const store = storeOf(world);
  expect(await inUnit(store, async (uow) => await uow.vectors.ofOwner("edge", edgeOwnerId(store.turn!.id, TurnEdgeKind.First)))).toHaveLength(count);
});

// ── the summary ──

steps.step("a warning says the summary of the turn is not kept", (world: World) => {
  const warn = warned.get(world);
  expect(warn, "no spy on the log").toBeDefined();
  const lines = warn!.mock.calls.map((call) => String(call[0]));
  warn!.mockRestore();
  expect(lines.some((line) => line.includes("is not kept") && line.includes(storeOf(world).turn!.id))).toBe(true);
});

steps.step("the summary of the turn on its timeline is the text of {int} characters, whole", async (world: World, length: number) => {
  const store = storeOf(world);
  const found = await inUnit(store, async (uow) => {
    const session = (await uow.sessions.get(store.session!.id))!;
    return await uow.summaries.turnSummary(store.turn!.id, session.activeTimelineId!);
  });
  expect(found, "the turn has no summary on its timeline").not.toBeNull();
  expect(found!.content.length).toBe(length);
  expect(found!.content === longText(length)).toBe(true);
});

steps.step("a session summary of {int} characters is stored and read back whole", async (world: World, length: number) => {
  const store = storeOf(world);
  const text = longText(length);
  const read = await inUnit(store, async (uow) => {
    const session = (await uow.sessions.get(store.session!.id))!;
    const timelineId = session.activeTimelineId!;
    await uow.summaries.add(
      newSessionSummary({ sessionId: session.id, timelineId, throughTurnId: store.turn!.id, revision: 1, trigger: SummaryTrigger.Tokens, content: text, producedBy: "summarizer:scripted" }),
    );
    return { latest: await uow.summaries.latest(session.id, timelineId), revisions: await uow.summaries.revisions(session.id, timelineId) };
  });
  expect(read.latest!.content.length).toBe(length);
  expect(read.latest!.content === text).toBe(true);
  expect(read.revisions).toHaveLength(1);
});

steps.step("a failure detail holding a text of {int} characters is bounded to {int} with the screen as before", (_world: World, length: number, bound: number) => {
  const detail = boundedDetail({ reason: "x ".repeat(length / 2) }, (text: string) => text);
  const kept = detail["reason"];
  expect(typeof kept).toBe("string");
  expect((kept as string).length).toBe(bound);
  expect((kept as string).endsWith(STORED_MARKER)).toBe(true);
});

steps.step("a failure detail with free text and no screen drops the text as before", () => {
  const detail = boundedDetail({ reason: "some free text, not a code" }, null);
  expect(detail["reason"]).toBeUndefined();
  expect(detail["dropped"]).toEqual(["reason"]);
});

steps.step("the summary of the turn on its timeline reads {string}", async (world: World, text: string) => {
  const store = storeOf(world);
  const found = await inUnit(store, async (uow) => {
    const session = (await uow.sessions.get(store.session!.id))!;
    return await uow.summaries.turnSummary(store.turn!.id, session.activeTimelineId!);
  });
  expect(found, "the turn has no summary on its timeline").not.toBeNull();
  expect(found!.content).toBe(text);
  expect(found!.tenant).toBe(store.session!.tenant);
  expect(found!.sessionId).toBe(store.session!.id);
});

steps.step("the summary of the turn was produced by {string}", async (world: World, producer: string) => {
  const store = storeOf(world);
  const rows = await inUnit(store, async (uow) => await uow.summaries.turnSummariesOf(store.session!.id));
  expect(rows.map((row) => row.producedBy)).toEqual([producer]);
});

steps.step("the session holds {int} turn summaries", async (world: World, count: number) => {
  const store = storeOf(world);
  const rows = await inUnit(store, async (uow) => await uow.summaries.turnSummariesOf(store.session!.id));
  expect(rows).toHaveLength(count);
});

steps.step("the session holds {int} turn summaries on another timeline", async (world: World, count: number) => {
  const store = storeOf(world);
  const rows = await inUnit(store, async (uow) => {
    const session = (await uow.sessions.get(store.session!.id))!;
    return (await uow.summaries.turnSummariesOf(store.session!.id)).filter((row) => row.timelineId !== session.activeTimelineId);
  });
  expect(rows).toHaveLength(count);
});

steps.step("an embedding job is queued for the summary of the turn with the model {string}", async (world: World, model: string) => {
  const store = storeOf(world);
  const job = await inUnit(store, async (uow) => {
    const rows = await uow.summaries.turnSummariesOf(store.session!.id);
    return await uow.embeddingJobs.get("turn_summary", rows[0]!.id);
  });
  expect(job, "no job for the summary").not.toBeNull();
  expect(job!.model).toBe(model);
});

steps.step("a summary of the turn is already stored on its timeline", async (world: World) => {
  const store = storeOf(world);
  await inUnit(store, async (uow) => {
    const session = (await uow.sessions.get(store.session!.id))!;
    await uow.summaries.addTurnSummary(
      newSessionTurnSummary({ turnId: store.turn!.id, timelineId: session.activeTimelineId!, sessionId: session.id, tenant: session.tenant, content: "the first", producedBy: "heuristic" }),
    );
  });
});
