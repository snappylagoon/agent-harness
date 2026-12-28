import type { AiAgent, AiAgentContext } from "@agent-harness/agent";
import { MEMORY_TIMING } from "@agent-harness/core";
import type { JournalPolicy } from "../JournalPolicy";
import { SessionState } from "../records";
import type { Session } from "../records";
import { SessionJournal } from "../SessionJournal";
import { offeringPricesOf } from "../Usage";
import type { OperationUnit } from "./SessionOperationRuns";
import { operationHistoryOf } from "../OperationRuns";
import { needsAutomaticTitle, runAfterTurnApart, unextractedMessages, type SideCallHistory } from "./SessionSideCalls";
import { sessionEmbeddingOf, type SessionEnv } from "./Support";

/**
 * Facts after the turn (`operations.memory.options.timing: after_turn`, the default).
 *
 * Option (b) of the turn-latency plan: a session operation run apart once the turn is saved, like the checkpoint producer.
 * Option (a), the agent's `settle: "later"`, was not chosen: it starts the node at once, concurrent with the end of the turn,
 * and it writes through a journal and unit that `TurnExecute` closes right after; `TurnExecute` has no `settled()` call.
 *
 * The state of one job (one turn):
 *
 *   | State                 | Event     | Next      | Note                                                      |
 *   | idle                  | TurnSaved | pending   | the turn reached final_answer and is saved                |
 *   | pending               | Taken     | running   | the host took it, apart from the turn                     |
 *   | running               | Returned  | stored    | the operation returned: facts and run rows are written    |
 *   | running               | Threw     | failed    | logged; the turn is untouched                             |
 *   | pending or running    | Abandon   | abandoned | session deleted or closed, branch dropped, host stopped   |
 *   | pending               | NewTurn   | pending   | the new turn does not wait                                |
 *   | any other pair        | any       | unchanged | stale or duplicate                                        |
 *
 * `stored`, `failed` and `abandoned` are final: the registry forgets the job after it tells its observers.
 */
export const FactsJobState = {
  Idle: "idle",
  Pending: "pending",
  Running: "running",
  Stored: "stored",
  Failed: "failed",
  Abandoned: "abandoned",
} as const;
export type FactsJobState = (typeof FactsJobState)[keyof typeof FactsJobState];

export const FactsJobEventKind = {
  TurnSaved: "turn_saved",
  Taken: "taken",
  Returned: "returned",
  Threw: "threw",
  Abandon: "abandon",
  NewTurn: "new_turn",
} as const;
export type FactsJobEventKind = (typeof FactsJobEventKind)[keyof typeof FactsJobEventKind];

export function nextFactsJob(state: FactsJobState, event: FactsJobEventKind): FactsJobState {
  switch (event) {
    case FactsJobEventKind.TurnSaved:
      return state === FactsJobState.Idle ? FactsJobState.Pending : state;
    case FactsJobEventKind.Taken:
      return state === FactsJobState.Pending ? FactsJobState.Running : state;
    case FactsJobEventKind.Returned:
      return state === FactsJobState.Running ? FactsJobState.Stored : state;
    case FactsJobEventKind.Threw:
      return state === FactsJobState.Running ? FactsJobState.Failed : state;
    case FactsJobEventKind.Abandon:
      return state === FactsJobState.Pending || state === FactsJobState.Running ? FactsJobState.Abandoned : state;
    case FactsJobEventKind.NewTurn:
      return state;
    default:
      return assertNeverEvent(event);
  }
}

function assertNeverEvent(event: never): never {
  throw new Error(`unhandled facts job event ${String(event)}`);
}

export type FactsJobObserver = (change: { readonly sessionId: string; readonly turnId: string; readonly event: FactsJobEventKind; readonly from: FactsJobState; readonly to: FactsJobState }) => void;

const FINAL: ReadonlySet<FactsJobState> = new Set([FactsJobState.Stored, FactsJobState.Failed, FactsJobState.Abandoned]);

/** The jobs in flight, one per turn. In memory only. */
export class FactsJobs {
  private readonly entries = new Map<string, { readonly sessionId: string; readonly turnId: string; state: FactsJobState }>();
  private readonly observers = new Set<FactsJobObserver>();

  static keyOf(sessionId: string, turnId: string): string {
    return `${sessionId}:${turnId}`;
  }

  /** Tests and tools watch every dispatch (also the stale ones, whose `from` equals `to`). Returns the way to stop watching. */
  observe(observer: FactsJobObserver): () => void {
    this.observers.add(observer);
    return () => void this.observers.delete(observer);
  }

  stateOf(sessionId: string, turnId: string): FactsJobState {
    return this.entries.get(FactsJobs.keyOf(sessionId, turnId))?.state ?? FactsJobState.Idle;
  }

  dispatch(sessionId: string, turnId: string, event: FactsJobEventKind): FactsJobState {
    const key = FactsJobs.keyOf(sessionId, turnId);
    const from = this.stateOf(sessionId, turnId);
    const to = nextFactsJob(from, event);
    if (FINAL.has(to) || to === FactsJobState.Idle) {
      this.entries.delete(key);
    } else {
      this.entries.set(key, { sessionId, turnId, state: to });
    }
    for (const observer of this.observers) {
      observer({ sessionId, turnId, event, from, to });
    }
    return to;
  }

  /** The turns of a session that have a job in flight. */
  turnsOf(sessionId: string): readonly string[] {
    return [...this.entries.values()].filter((entry) => entry.sessionId === sessionId).map((entry) => entry.turnId);
  }
}

export const factsJobs = new FactsJobs();

/** Abandons every job of a session that was deleted or closed: a result that arrives later is stale and writes nothing. */
export function cancelFactsJobsOf(sessionId: string, jobs: FactsJobs = factsJobs): void {
  for (const turnId of jobs.turnsOf(sessionId)) {
    jobs.dispatch(sessionId, turnId, FactsJobEventKind.Abandon);
  }
}

/** A session starts a new turn: its pending jobs stay pending (the new turn does not wait for them). */
export function noteNewTurnOf(sessionId: string, jobs: FactsJobs = factsJobs): void {
  for (const turnId of jobs.turnsOf(sessionId)) {
    jobs.dispatch(sessionId, turnId, FactsJobEventKind.NewTurn);
  }
}

export type FactsJobInput = {
  readonly sessionId: string;
  readonly turnId: string;
  readonly timelineId: string;
  readonly agent: AiAgent;
  readonly agentContext: AiAgentContext;
  /** The journal policy of the turn: its post-turn side-call fields are used. */
  readonly policy: JournalPolicy;
  readonly jobs?: FactsJobs;
};

/** Build the policy for post-turn operations (`after_turn` timing, or everything on a non-graph harness). */
export function afterTurnPolicyOf(policy: JournalPolicy, timelineId: string, hasGraph = true): JournalPolicy {
  const memory = policy.memory && (!hasGraph || policy.memoryTiming === MEMORY_TIMING.AfterTurn);
  const title = !hasGraph && policy.title;
  return { ...policy, title, summary: false, memory, timelineId };
}

export function hasAfterTurnWork(policy: JournalPolicy, hasGraph = true): boolean {
  const after = afterTurnPolicyOf(policy, policy.timelineId ?? "", hasGraph);
  return after.memory || after.title;
}

/**
 * Called when a turn is saved as `final_answer`: marks the job pending, then hands it to the host. It never waits and never throws.
 * Where the environment has no `startFacts`, nothing starts.
 */
export function startFactsAfterTurn(env: SessionEnv, input: FactsJobInput): void {
  try {
    if (env.startFacts === undefined) {
      return;
    }
    (input.jobs ?? factsJobs).dispatch(input.sessionId, input.turnId, FactsJobEventKind.TurnSaved);
    env.startFacts(input);
  } catch (error) {
    console.warn(`session ${input.sessionId}: the facts job could not start`, error);
  }
}

/** The session is still active and the turn is still on its timeline. */
async function alive(env: SessionEnv, input: FactsJobInput): Promise<Session | null> {
  const session = await env.uow.sessions.get(input.sessionId);
  if (session === null || session.state !== SessionState.Active) {
    return null;
  }
  const turns = await env.uow.turns.onTimeline(input.timelineId);
  return turns.some((turn) => turn.id === input.turnId) ? session : null;
}

/**
 * Runs the post-turn operations (`memory.extract` and any non-graph `title.generate`) of one finished turn,
 * in parallel with no database unit held during the model calls. The turn row itself is never touched.
 * Results are written only while the job is `running`, the session is active and the turn is on its timeline.
 * It never throws: a failure is logged, the state becomes `failed`, and the final state is returned.
 */
export async function runFactsJob(inUnit: OperationUnit, input: FactsJobInput, inReadUnit: OperationUnit = inUnit): Promise<FactsJobState> {
  const jobs = input.jobs ?? factsJobs;
  const { sessionId, turnId } = input;
  const state = () => jobs.stateOf(sessionId, turnId);
  let last: FactsJobState = FactsJobState.Abandoned;
  try {
    if (jobs.dispatch(sessionId, turnId, FactsJobEventKind.Taken) !== FactsJobState.Running) {
      return FactsJobState.Abandoned;
    }
    // Three steps, and no unit is held while the model runs (a unit holds the one database connection; a slow call
    // starved every other caller: `LeaseTimeoutError ... held by "host.facts"`). Same shape as `runSessionOperationApart`.
    //   1. gather: a short read unit (the read lease, `inReadUnit`) reads the session and the turn.
    //   2. call:   the model runs in parallel with no unit; earlier runs are read through a short read unit each; the runs are buffered.
    //   3. store:  one write unit stores all the buffered runs with one commit, only while the job still runs and the turn is still there.
    const postPolicy = afterTurnPolicyOf(input.policy, input.timelineId, input.agent.harness.capabilities.graph);
    const gathered = await inReadUnit(async (env) => {
      const session = await alive(env, input);
      const turn = await env.uow.turns.get(turnId);
      if (session === null || turn === null) {
        return null;
      }
      const needsTitle = postPolicy.title && (await needsAutomaticTitle(env, session));
      const unextracted = postPolicy.memory ? await unextractedMessages(env.uow, input.agentContext, turnId) : null;
      return { env, session, turn, needsTitle, unextracted };
    });
    if (gathered === null) {
      jobs.dispatch(sessionId, turnId, FactsJobEventKind.Abandon);
      return FactsJobState.Abandoned;
    }
    const history: SideCallHistory = { recent: async (query) => await inReadUnit(async (env) => await operationHistoryOf(env.uow).recent(query)) };
    const made = await runAfterTurnApart(
      gathered.env,
      input.agent,
      input.agentContext,
      gathered.session,
      input.timelineId,
      turnId,
      history,
      postPolicy,
      gathered.needsTitle,
      gathered.unextracted,
    );
    const failed = await inUnit(async (env) => {
      if (state() !== FactsJobState.Running || (await alive(env, input)) === null) {
        return made.failed;
      }
      const journal = new SessionJournal(env.uow, gathered.session, gathered.turn, postPolicy, {
        embeddingModel: sessionEmbeddingOf(env)?.model ?? null,
        screen: env.screen,
        offering: offeringPricesOf(env.client),
        hooks: env.hooks,
      });
      await journal.recordRuns(made.runs, env.clock.now());
      return made.failed;
    });
    // A stale event (the job was abandoned meanwhile) leaves no entry: the job is abandoned.
    const settled = jobs.dispatch(sessionId, turnId, failed ? FactsJobEventKind.Threw : FactsJobEventKind.Returned);
    last = settled === FactsJobState.Idle ? FactsJobState.Abandoned : settled;
  } catch (error) {
    const settled = jobs.dispatch(sessionId, turnId, FactsJobEventKind.Threw);
    last = settled === FactsJobState.Idle ? FactsJobState.Abandoned : settled;
    console.warn(`session ${sessionId}: the post-turn operations of turn ${turnId} failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  return last;
}
