import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { AiDelegate } from "@agent-harness/agent/Delegates";
import { ManualClock } from "@agent-harness/core/Clock";
import type { IAccessPolicy } from "@agent-harness/sessions/Access";
import type { Session, SessionTurn } from "@agent-harness/sessions/records/index";
import { type GenerateOutput, generate } from "@agent-harness/sessions/services/SessionGeneration";
import { type PendingApproval, listPendingApprovals } from "@agent-harness/sessions/services/SessionApprovals";
import { type SessionEnv, createSessionEnv } from "@agent-harness/sessions/services/Support";
import type { AiApprover } from "@agent-harness/agent/tools/Approval";
import type { ISessionUnitOfWork } from "@agent-harness/sessions/repositories/UnitOfWork";
import { fileUnit, seedSession } from "../db/support";
import { ScriptedGenerator, SlowModel, ann, answer, delegateAgent, noteTool, toolCall, until } from "./SubAgentSupport";
import { sourceOf } from "./ServicesCSupport";

export { ScriptedGenerator, SlowModel, ann, answer, bob, delegateAgent, noteTool, toolCall, until } from "./SubAgentSupport";

export type EscalationWorld = {
  /** The run's environment: one connection for the run, children and the escalating approver (a test database has one writer). */
  readonly env: SessionEnv;
  /** Another process: a second connection on the same database file. */
  readonly other: SessionEnv;
  readonly otherUow: ISessionUnitOfWork;
  readonly rootId: string;
  /** The clock every environment of the world reads. */
  readonly clock: ManualClock;
  /** Another process again: a new connection, for two answerers at once. */
  readonly another: () => SessionEnv;
  /** What the `save_note` tool wrote. */
  readonly saved: string[];
  /** Run the lead on `message` (it starts at once). */
  readonly run: (message?: string) => Promise<GenerateOutput>;
  /** The same, with the run itself, to cancel. */
  readonly start: (message?: string) => { readonly done: Promise<GenerateOutput>; readonly run: ReturnType<typeof generate> };
};

export type EscalationOptions = {
  readonly lead: ScriptedGenerator;
  readonly delegates: (saved: string[]) => readonly AiDelegate[];
  /** An approver the host gave the lead (an explicit one). */
  readonly leadApprover?: AiApprover;
  readonly access?: IAccessPolicy;
  readonly poll?: number;
};

/** A session on a database file, whose lead (scripted) has `delegates`; the lead has no approver unless `leadApprover` says. */
export async function escalationWorld(options: EscalationOptions): Promise<EscalationWorld> {
  const path = join(mkdtempSync(join(tmpdir(), "escalation-")), "escalation.sqlite");
  const first = fileUnit(path, true);
  const seeded = await seedSession(first, { ownerId: "ann" });
  await first.commit();
  const saved: string[] = [];
  const clock = new ManualClock(new Date());
  const delegates = options.delegates(saved);
  const approver = options.leadApprover !== undefined ? { approver: options.leadApprover } : {};
  const env = createSessionEnv({
    uow: first,
    clock,
    agents: sourceOf(options.lead, { clock, delegates, ...approver }),
    // the beat is how a cancel asked for from another process reaches the run
    heartbeatSeconds: 0.05,
    cancelPollSeconds: options.poll ?? 0.02,
    ...(options.access !== undefined ? { access: options.access } : {}),
  });
  const otherUow = fileUnit(path, false);
  const other = createSessionEnv({
    uow: otherUow,
    clock,
    cancelPollSeconds: options.poll ?? 0.02,
    ...(options.access !== undefined ? { access: options.access } : {}),
  });
  // a session run starts when it is awaited: `done` awaits it now
  const start = (message = "go"): { readonly done: Promise<GenerateOutput>; readonly run: ReturnType<typeof generate> } => {
    const running = generate(env, { caller: ann, sessionId: seeded.session.id, message });
    return { done: (async () => await running)(), run: running };
  };
  const another = (): SessionEnv =>
    createSessionEnv({ uow: fileUnit(path, false), clock, ...(options.access !== undefined ? { access: options.access } : {}) });
  const run = async (message = "go"): Promise<GenerateOutput> => await start(message).done;
  return { env, other, otherUow, rootId: seeded.session.id, clock, another, saved, run, start };
}

/** A delegate whose agent writes `text` with `save_note` (which asks a person), then answers `final`. */
export function writer(name: string, text: string, saved: string[], final = "saved", model?: ScriptedGenerator): AiDelegate {
  return {
    name,
    description: `${name} saves notes.`,
    agent: delegateAgent(name, model ?? new ScriptedGenerator(toolCall("save_note", { input: { text } }), answer(final)), {
      tools: [noteTool(saved)],
    }),
  };
}

/** A delegate that calls `inner` on a task, then says `final`. */
export function forwarder(name: string, inner: AiDelegate, final = "middle done", extra: Parameters<typeof delegateAgent>[2] = {}): AiDelegate {
  return {
    name,
    description: `${name} hands the work on.`,
    agent: delegateAgent(name, new ScriptedGenerator(toolCall(inner.name, { input: { task: `${inner.name}, please` } }), answer(final)), {
      delegates: [inner],
      ...extra,
    }),
  };
}

/** The lead's script: call `name`, then say `final`. */
export function leadCalling(name: string, final = "done"): ScriptedGenerator {
  return new ScriptedGenerator(toolCall(name, { input: { task: "do it" } }), answer(final));
}

/** The pending asks at `sessionId` as another process sees them (and its read transaction ended). */
export async function pendingAt(world: EscalationWorld, sessionId: string, caller = ann): Promise<readonly PendingApproval[]> {
  try {
    return await listPendingApprovals(world.other, { caller, sessionId });
  } finally {
    await world.other.uow.commit();
  }
}

/** Wait until `sessionId` has `count` pending asks, and return them. */
export async function waitPending(world: EscalationWorld, sessionId: string, count = 1): Promise<readonly PendingApproval[]> {
  let seen: readonly PendingApproval[] = [];
  await until(async () => {
    seen = await pendingAt(world, sessionId);
    return seen.length >= count;
  });
  return seen;
}

/** The sub-agent sessions of `sessionId`, as another process sees them. */
export async function childrenOf(world: EscalationWorld, sessionId: string): Promise<readonly Session[]> {
  const found = await world.other.uow.sessions.childrenOf(sessionId);
  await world.other.uow.commit();
  return found;
}

/** The only turn of a sub-agent's session. */
export async function turnOf(world: EscalationWorld, session: Session): Promise<SessionTurn> {
  const turns = await world.other.uow.turns.onTimeline(session.activeTimelineId as string);
  await world.other.uow.commit();
  return turns[0]!;
}

/** Wait until the sub-agent's turn is in one of `states`; returns the state. */
export async function waitTurn(world: EscalationWorld, session: Session, states: readonly string[], timeoutMs = 30_000): Promise<string> {
  let state = "";
  await until(async () => {
    state = (await turnOf(world, session)).state;
    return states.includes(state);
  }, timeoutMs);
  return state;
}

/** A three-level chain: the lead calls `middle`, which calls `digger`, which writes `text`. */
export function threeLevels(
  text = "deep",
  options: { readonly diggerModel?: ScriptedGenerator; readonly middleExtra?: Parameters<typeof delegateAgent>[2] } = {},
): (saved: string[]) => readonly AiDelegate[] {
  return (saved) => [forwarder("middle", writer("digger", text, saved, "saved", options.diggerModel), "middle done", options.middleExtra)];
}
