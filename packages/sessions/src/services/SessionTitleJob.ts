import type { AiAgent, OperationsSettings } from "@agent-harness/agent";
import type { AiCaller, AiMessage } from "@agent-harness/core";
import { newJournalPolicy } from "../JournalPolicy";
import { SessionState } from "../records";
import type { Session } from "../records";
import { SessionJournal } from "../SessionJournal";
import { offeringPricesOf } from "../Usage";
import { operationHistoryOf } from "../OperationRuns";
import type { OperationUnit } from "./SessionOperationRuns";
import { generateTitleApart, needsAutomaticTitle, type SideCallHistory } from "./SessionSideCalls";
import type { SessionEnv } from "./Support";


/**
 * Lifecycle of the automatic session title job, per session.
 *
 *   Idle ──TurnStarted──▶ Pending ──Taken──▶ Running ──Returned──▶ Done
 *                             │                 │
 *                             │                 ├──Threw────▶ Failed ──TurnStarted──▶ Pending
 *                             └──Abandon──▶ Abandoned ◀─Abandon──┘
 */
export const TitleJobState = {
  Idle: "idle",
  Pending: "pending",
  Running: "running",
  Done: "done",
  Failed: "failed",
  Abandoned: "abandoned",
} as const;
export type TitleJobState = (typeof TitleJobState)[keyof typeof TitleJobState];

export const TitleJobEventKind = {
  TurnStarted: "turn_started",
  Taken: "taken",
  Returned: "returned",
  Threw: "threw",
  Abandon: "abandon",
} as const;
export type TitleJobEventKind = (typeof TitleJobEventKind)[keyof typeof TitleJobEventKind];

function assertNever(value: never): never {
  throw new Error(`unhandled title job state or event: ${JSON.stringify(value)}`);
}

export function nextTitleJob(state: TitleJobState, event: TitleJobEventKind): TitleJobState {
  switch (state) {
    case TitleJobState.Idle:
    case TitleJobState.Failed:
    case TitleJobState.Abandoned:
      switch (event) {
        case TitleJobEventKind.TurnStarted:
          return TitleJobState.Pending;
        case TitleJobEventKind.Taken:
        case TitleJobEventKind.Returned:
        case TitleJobEventKind.Threw:
        case TitleJobEventKind.Abandon:
          return state;
        default:
          return assertNever(event);
      }
    case TitleJobState.Pending:
      switch (event) {
        case TitleJobEventKind.Taken:
          return TitleJobState.Running;
        case TitleJobEventKind.Abandon:
          return TitleJobState.Abandoned;
        case TitleJobEventKind.TurnStarted:
        case TitleJobEventKind.Returned:
        case TitleJobEventKind.Threw:
          return state;
        default:
          return assertNever(event);
      }
    case TitleJobState.Running:
      switch (event) {
        case TitleJobEventKind.Returned:
          return TitleJobState.Done;
        case TitleJobEventKind.Threw:
          return TitleJobState.Failed;
        case TitleJobEventKind.Abandon:
          return TitleJobState.Abandoned;
        case TitleJobEventKind.TurnStarted:
        case TitleJobEventKind.Taken:
          return state;
        default:
          return assertNever(event);
      }
    case TitleJobState.Done:
      switch (event) {
        case TitleJobEventKind.TurnStarted:
          return TitleJobState.Pending;
        case TitleJobEventKind.Abandon:
          return TitleJobState.Abandoned;
        case TitleJobEventKind.Taken:
        case TitleJobEventKind.Returned:
        case TitleJobEventKind.Threw:
          return state;
        default:
          return assertNever(event);
      }
    default:
      return assertNever(state);
  }
}

function liveState(state: TitleJobState): boolean {
  switch (state) {
    case TitleJobState.Pending:
    case TitleJobState.Running:
      return true;
    case TitleJobState.Idle:
    case TitleJobState.Done:
    case TitleJobState.Failed:
    case TitleJobState.Abandoned:
      return false;
    default:
      return assertNever(state);
  }
}

export class TitleJobs {
  private readonly states = new Map<string, TitleJobState>();

  stateOf(sessionId: string): TitleJobState {
    return this.states.get(sessionId) ?? TitleJobState.Idle;
  }

  dispatch(sessionId: string, event: TitleJobEventKind): TitleJobState {
    const next = nextTitleJob(this.stateOf(sessionId), event);
    if (liveState(next)) {
      this.states.set(sessionId, next);
    } else {
      this.states.delete(sessionId);
    }
    return next;
  }

  abandonSession(sessionId: string): void {
    if (this.states.has(sessionId)) {
      this.dispatch(sessionId, TitleJobEventKind.Abandon);
    }
  }

  get size(): number {
    return this.states.size;
  }
}

export const titleJobs = new TitleJobs();

export function cancelTitleJobsOf(sessionId: string, jobs: TitleJobs = titleJobs): void {
  jobs.abandonSession(sessionId);
}

export type TitleJobInput = {
  readonly sessionId: string;
  readonly turnId: string;
  readonly timelineId: string;
  readonly agent: AiAgent;
  readonly message: AiMessage;
  readonly main: string;
  readonly operations: OperationsSettings | undefined;
  readonly caller: AiCaller | null;
  readonly systemPrompt?: string | null;
  readonly jobs?: TitleJobs;
};

/**
 * Called at turn start when automatic session titling is enabled: marks the job pending and hands it to the host
 * so it runs in parallel with model generation without blocking turn completion.
 */
export function startTitleAlongsideTurn(env: SessionEnv, input: TitleJobInput): void {
  try {
    if (env.startTitle === undefined) {
      return;
    }
    const jobs = input.jobs ?? titleJobs;
    if (liveState(jobs.stateOf(input.sessionId))) {
      return;
    }
    jobs.dispatch(input.sessionId, TitleJobEventKind.TurnStarted);
    env.startTitle(input);
  } catch (error) {
    console.warn(`session ${input.sessionId}: the title job could not start`, error);
  }
}

async function activeSession(env: SessionEnv, sessionId: string): Promise<Session | null> {
  const session = await env.uow.sessions.get(sessionId);
  return session !== null && session.state === SessionState.Active ? session : null;
}

/**
 * Generates an automatic session title in parallel with turn generation, holding NO database unit while the model runs.
 * Re-checks `needsAutomaticTitle` before storing so a concurrent manual rename by the person always wins.
 */
export async function runTitleJob(inUnit: OperationUnit, input: TitleJobInput): Promise<TitleJobState> {
  const jobs = input.jobs ?? titleJobs;
  const { sessionId, turnId, timelineId } = input;
  const state = () => jobs.stateOf(sessionId);
  let last: TitleJobState = TitleJobState.Abandoned;
  try {
    if (jobs.dispatch(sessionId, TitleJobEventKind.Taken) !== TitleJobState.Running) {
      return TitleJobState.Abandoned;
    }
    const gathered = await inUnit(async (env) => {
      const session = await activeSession(env, sessionId);
      const turn = await env.uow.turns.get(turnId);
      if (session === null || turn === null || !(await needsAutomaticTitle(env, session))) {
        return null;
      }
      return { env, session, turn };
    });
    if (gathered === null) {
      jobs.dispatch(sessionId, TitleJobEventKind.Abandon);
      return TitleJobState.Abandoned;
    }
    const history: SideCallHistory = { recent: async (query) => await inUnit(async (env) => await operationHistoryOf(env.uow).recent(query)) };
    const made = await generateTitleApart(
      gathered.env,
      input.agent,
      gathered.session,
      timelineId,
      turnId,
      input.message,
      {
        main: input.main,
        operations: input.operations,
        caller: input.caller,
        systemPrompt: input.systemPrompt ?? null,
        history,
      },
    );
    const failed = await inUnit(async (env) => {
      if (state() !== TitleJobState.Running) {
        return made.failed;
      }
      const session = await activeSession(env, sessionId);
      const turn = await env.uow.turns.get(turnId);
      if (session === null || turn === null) {
        return made.failed;
      }
      const projectTitle = await needsAutomaticTitle(env, session);
      const policy = newJournalPolicy({ timelineId, title: projectTitle });
      const journal = new SessionJournal(env.uow, session, turn, policy, {
        screen: env.screen,
        offering: offeringPricesOf(env.client),
        hooks: env.hooks,
      });
      for (const { run, attempts } of made.runs) {
        await journal.recordRun(run, attempts, env.clock.now());
      }
      return made.failed;
    });
    const settled = jobs.dispatch(sessionId, failed ? TitleJobEventKind.Threw : TitleJobEventKind.Returned);
    last = settled === TitleJobState.Idle ? TitleJobState.Abandoned : settled;
  } catch (error) {
    const settled = jobs.dispatch(sessionId, TitleJobEventKind.Threw);
    last = settled === TitleJobState.Idle ? TitleJobState.Abandoned : settled;
    console.warn(`session ${sessionId}: the title job of turn ${turnId} failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  return last;
}
