import type { AiAgent, AiAgentContext } from "@agent-harness/agent";
import type { JournalPolicy } from "../JournalPolicy";
import { SessionState } from "../records";
import type { Session } from "../records";
import { SessionJournal } from "../SessionJournal";
import { offeringPricesOf } from "../Usage";
import type { OperationUnit } from "./SessionOperationRuns";
import { operationHistoryOf } from "../OperationRuns";
import { extractFactsApart, type SideCallHistory } from "./SessionSideCalls";
import type { SessionEnv } from "./Support";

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
  /** The journal policy of the turn: only its memory fields are used. */
  readonly policy: JournalPolicy;
  readonly jobs?: FactsJobs;
};

/**
 * Called when a turn is saved as `final_answer`: marks the job pending, then hands it to the host. It never waits and never throws.
 * Where the environment has no `startFacts`, nothing starts (and the facts of the turn are not extracted).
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
 * Extracts the facts of one finished turn, in a unit of its own. The turn is never touched.
 * Facts are written only while the job is `running`, the session is active and the turn is on its timeline.
 * It never throws: a failure is logged, the state becomes `failed`, and the final state is returned.
 */
export async function runFactsJob(inUnit: OperationUnit, input: FactsJobInput): Promise<FactsJobState> {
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
    //   1. gather: a short unit reads the session and the turn.
    //   2. call:   the model runs with no unit; earlier runs are read through a short unit each; the runs it ends with are kept in memory.
    //   3. store:  a second short unit stores the kept runs, only while the job still runs and the turn is still there.
    const gathered = await inUnit(async (env) => {
      const session = await alive(env, input);
      const turn = await env.uow.turns.get(turnId);
      return session === null || turn === null ? null : { env, session, turn };
    });
    if (gathered === null) {
      jobs.dispatch(sessionId, turnId, FactsJobEventKind.Abandon);
      return FactsJobState.Abandoned;
    }
    const memoryOnly: JournalPolicy = { ...input.policy, title: false, summary: false, turnSummary: false, memory: true, timelineId: input.timelineId };
    const history: SideCallHistory = { recent: async (query) => await inUnit(async (env) => await operationHistoryOf(env.uow).recent(query)) };
    const made = await extractFactsApart(gathered.env, input.agent, input.agentContext, gathered.session, input.timelineId, turnId, history, memoryOnly.memoryKinds);
    const failed = await inUnit(async (env) => {
      if (state() !== FactsJobState.Running || (await alive(env, input)) === null) {
        return made.failed;
      }
      const journal = new SessionJournal(env.uow, gathered.session, gathered.turn, memoryOnly, { screen: env.screen, offering: offeringPricesOf(env.client), hooks: env.hooks });
      for (const { run, attempts } of made.runs) {
        await journal.recordRun(run, attempts, env.clock.now());
      }
      return made.failed;
    });
    // A stale event (the job was abandoned meanwhile) leaves no entry: the job is abandoned.
    const settled = jobs.dispatch(sessionId, turnId, failed ? FactsJobEventKind.Threw : FactsJobEventKind.Returned);
    last = settled === FactsJobState.Idle ? FactsJobState.Abandoned : settled;
  } catch (error) {
    const settled = jobs.dispatch(sessionId, turnId, FactsJobEventKind.Threw);
    last = settled === FactsJobState.Idle ? FactsJobState.Abandoned : settled;
    console.warn(`session ${sessionId}: the facts of turn ${turnId} could not be extracted: ${error instanceof Error ? error.message : String(error)}`);
  }
  return last;
}
