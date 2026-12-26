// The personas of the stress run (docs/STRESS.md). A persona is a small state machine: a pure transition function
// (`stepPersona`) turns a snapshot and an event into the next snapshot and one command. The runner (`runPersona`) does the
// I/O of the command through the driver and feeds the result back as the next event. Commands are requests; events are facts.
import { ASK_USER_QUESTION } from "@agent-harness/agent";
import { WireErrorCode, WireTurnState } from "@agent-harness/client-sdk";
import { STRESS_ASK_INPUT, STRESS_ORCH_DEFAULT_ASK_SHARE, STRESS_ORCH_DEFAULT_CHILDREN, StressContinue, mulberry32 } from "@agent-harness/plugin-providers/StressScript";

import { ORCH_LEAD_AGENT } from "./Agents";
import { isAgentError } from "./Driver";
import type { Driver } from "./Driver";

export const PersonaName = {
  Typist: "typist",
  Spammer: "spammer",
  Fanout: "fanout",
  Answerer: "answerer",
  Reader: "reader",
  Tabber: "tabber",
  Gitter: "gitter",
  Churner: "churner",
  /** The orchestrator persona (R13): one lead turn that starts N sub-agents, then it waits for them. It runs one cycle and stops. */
  Orch: "orch",
} as const;
export type PersonaName = (typeof PersonaName)[keyof typeof PersonaName];
export const PERSONA_NAMES: readonly PersonaName[] = Object.values(PersonaName);

/** The personas whose cycle needs no turn of its own: they start with an action, not with a send. */
export function startsWithAct(name: PersonaName): boolean {
  return name === PersonaName.Reader || name === PersonaName.Tabber || name === PersonaName.Gitter;
}

/** The phase of one persona. `Stopped` is final: every later event is stale and changes nothing. */
export const PersonaState = {
  Idle: "idle",
  Sending: "sending",
  Following: "following",
  Acting: "acting",
  Thinking: "thinking",
  Stopped: "stopped",
} as const;
export type PersonaState = (typeof PersonaState)[keyof typeof PersonaState];

export const StopReason = { Requested: "requested", TooManyFailures: "too_many_failures", Broken: "broken", Done: "done" } as const;
export type StopReason = (typeof StopReason)[keyof typeof StopReason];

type Counters = { readonly failures: number; readonly cycles: number };
export type PersonaSnapshot =
  | ({ readonly state: typeof PersonaState.Idle } & Counters)
  | ({ readonly state: typeof PersonaState.Sending; readonly sent: number; readonly turnId: string | null } & Counters)
  | ({ readonly state: typeof PersonaState.Following; readonly turnId: string } & Counters)
  | ({ readonly state: typeof PersonaState.Acting; readonly done: number; readonly turnId: string | null } & Counters)
  | ({ readonly state: typeof PersonaState.Thinking } & Counters)
  | { readonly state: typeof PersonaState.Stopped; readonly reason: StopReason; readonly failures: number; readonly cycles: number };

export const PersonaEventKind = {
  Start: "start",
  Sent: "sent",
  Followed: "followed",
  Acted: "acted",
  Polled: "polled",
  Thought: "thought",
  Failed: "failed",
  Stop: "stop",
} as const;
export type PersonaEventKind = (typeof PersonaEventKind)[keyof typeof PersonaEventKind];

export type PersonaEvent =
  | { readonly kind: typeof PersonaEventKind.Start }
  | { readonly kind: typeof PersonaEventKind.Sent; readonly turnId: string | null }
  | { readonly kind: typeof PersonaEventKind.Followed; readonly timedOut: boolean }
  /** One action ended; `more` says whether the persona has another action in this cycle. */
  | { readonly kind: typeof PersonaEventKind.Acted; readonly more: boolean }
  /** An answerer poll ended; `found` says whether it answered an ask. */
  | { readonly kind: typeof PersonaEventKind.Polled; readonly found: boolean }
  | { readonly kind: typeof PersonaEventKind.Thought }
  | { readonly kind: typeof PersonaEventKind.Failed }
  | { readonly kind: typeof PersonaEventKind.Stop };

/** Polls of an answerer beside an orch lead: it answers the asks of the sub-agents for about a minute (an ask of a sub-agent expires after 90 s). */
export const ORCH_ANSWERER_POLLS = 400;

export const PersonaCommandKind = { None: "none", Send: "send", Follow: "follow", Act: "act", Poll: "poll", Think: "think" } as const;
export type PersonaCommandKind = (typeof PersonaCommandKind)[keyof typeof PersonaCommandKind];
export type PersonaCommand =
  | { readonly kind: typeof PersonaCommandKind.None }
  | { readonly kind: typeof PersonaCommandKind.Send }
  | { readonly kind: typeof PersonaCommandKind.Follow; readonly turnId: string }
  | { readonly kind: typeof PersonaCommandKind.Act; readonly index: number; readonly turnId: string | null }
  | { readonly kind: typeof PersonaCommandKind.Poll; readonly attempt: number }
  | { readonly kind: typeof PersonaCommandKind.Think };

export type Range = { readonly minMs: number; readonly maxMs: number };

export type PersonaOptions = {
  /** Think time between two cycles. */
  readonly think: Range;
  /** Spammer: messages sent without waiting in one cycle. */
  readonly burst: number;
  /** Failures in a row that stop the persona. */
  readonly maxFailures: number;
  /** Answerer: polls of the waiting list before it waits for the end of its own turn. */
  readonly maxPolls: number;
  /** Answerer: delay before an answer. */
  readonly answerDelay: Range;
  /** Tabber: streams opened in one cycle (a whole number range). */
  readonly streams: CountRange;
  /** Gitter: pause between two polls of the workspace status. */
  readonly pollMs: number;
  /** Gitter: polls of the workspace status in one cycle. */
  readonly pollRounds: number;
  /** Gitter: workspaces made in one cycle, from 1 to this. */
  readonly workspacesMax: number;
  /** Reader: turns in one transcript page, and sessions in one list page. */
  readonly pageSize: number;
  /** Reader: pages read back in one transcript or list walk. */
  readonly pageDepth: number;
  /** Orch: sub-agents the lead starts (0: the script default). */
  readonly children: number;
  /** Orch: the share of the children that first ask a question. */
  readonly askShare: number;
  /** Orch: the longest wait for the lead turn and, after it, for the children to end. */
  readonly childTimeoutMs: number;
  /** Answerer: send the wrong-kind answer first and the second answer twice (R6). Off beside an orch lead (R13): the answerer then only answers. */
  readonly answerChecks: boolean;
};

export type CountRange = { readonly min: number; readonly max: number };

/** The longest wait of the orch persona for the lead turn, and then for the children (each wait on its own). */
export const ORCH_CHILD_TIMEOUT_MS = 300_000;

const BASE: PersonaOptions = {
  think: { minMs: 500, maxMs: 3000 },
  burst: 1,
  maxFailures: 5,
  maxPolls: 0,
  answerDelay: { minMs: 0, maxMs: 0 },
  streams: { min: 0, max: 0 },
  pollMs: 1000,
  pollRounds: 0,
  workspacesMax: 0,
  pageSize: 20,
  pageDepth: 0,
  children: 0,
  askShare: STRESS_ORCH_DEFAULT_ASK_SHARE,
  childTimeoutMs: ORCH_CHILD_TIMEOUT_MS,
  answerChecks: true,
};

export const DEFAULT_PERSONA_OPTIONS: Readonly<Record<PersonaName, PersonaOptions>> = {
  typist: BASE,
  spammer: { ...BASE, think: { minMs: 1000, maxMs: 4000 }, burst: 8 },
  fanout: { ...BASE, think: { minMs: 2000, maxMs: 6000 } },
  answerer: { ...BASE, think: { minMs: 500, maxMs: 2000 }, maxPolls: 40, answerDelay: { minMs: 100, maxMs: 2000 } },
  reader: { ...BASE, think: { minMs: 200, maxMs: 1500 }, pageSize: 20, pageDepth: 5 },
  tabber: { ...BASE, think: { minMs: 1000, maxMs: 3000 }, streams: { min: 3, max: 30 } },
  gitter: { ...BASE, think: { minMs: 1000, maxMs: 3000 }, pollMs: 1000, pollRounds: 3, workspacesMax: 10 },
  churner: { ...BASE, think: { minMs: 200, maxMs: 1000 } },
  orch: { ...BASE, maxFailures: 1 },
};

/** The spammer's actions of one cycle, in order: withdraw, move, cancel the running turn, drain. */
export const SPAMMER_ACTIONS = ["withdraw", "move", "cancel", "drain"] as const;
export type SpammerAction = (typeof SPAMMER_ACTIONS)[number];
/** The fanout's actions of one cycle: watch the jobs and cancel half of the children. */
export const FANOUT_ACTIONS = ["cancel_half"] as const;
/** The orch persona's one action: wait until every sub-agent job has ended. */
export const ORCH_ACTIONS = ["wait_children"] as const;
/** The reader's actions of one cycle: walk a seeded transcript back, page the session list, search the history. */
export const READER_ACTIONS = ["transcript", "list", "search"] as const;
/** The tabber's actions of one cycle: open streams and drop them, then reconnect with the last cursor. */
export const TABBER_ACTIONS = ["open_drop", "reconnect"] as const;
/** The gitter's actions of one cycle: make the workspaces, poll their status, remove them. */
export const GITTER_ACTIONS = ["create", "poll", "remove"] as const;

const NONE: PersonaCommand = { kind: PersonaCommandKind.None };
const SEND: PersonaCommand = { kind: PersonaCommandKind.Send };
const THINK: PersonaCommand = { kind: PersonaCommandKind.Think };

const stopped = (from: PersonaSnapshot, reason: StopReason): PersonaSnapshot => ({ state: PersonaState.Stopped, reason, failures: from.failures, cycles: from.cycles });
const thinking = (from: Counters, ok: boolean): PersonaSnapshot => ({ state: PersonaState.Thinking, failures: ok ? 0 : from.failures + 1, cycles: ok ? from.cycles + 1 : from.cycles });
const sending = (from: Counters): PersonaSnapshot => ({ state: PersonaState.Sending, sent: 0, turnId: null, failures: from.failures, cycles: from.cycles });
const same = (snapshot: PersonaSnapshot): { snapshot: PersonaSnapshot; command: PersonaCommand } => ({ snapshot, command: NONE });

export type Step = { readonly snapshot: PersonaSnapshot; readonly command: PersonaCommand };

export const INITIAL_SNAPSHOT: PersonaSnapshot = { state: PersonaState.Idle, failures: 0, cycles: 0 };

/** The next snapshot and command of a persona. Pure: no I/O, no clock, no random. An event that does not fit the phase is stale and changes nothing. */
export function stepPersona(name: PersonaName, options: PersonaOptions, snapshot: PersonaSnapshot, event: PersonaEvent): Step {
  if (snapshot.state === PersonaState.Stopped) return same(snapshot);
  if (event.kind === PersonaEventKind.Stop) return same(stopped(snapshot, StopReason.Requested));
  if (event.kind === PersonaEventKind.Failed) {
    // The orch persona runs one cycle: a failure ends it, it never sends a second lead turn.
    if (name === PersonaName.Orch) return same(stopped({ ...snapshot, failures: snapshot.failures + 1 }, StopReason.Broken));
    if (snapshot.failures + 1 >= options.maxFailures) return same(stopped({ ...snapshot, failures: snapshot.failures + 1 }, StopReason.TooManyFailures));
    return { snapshot: thinking(snapshot, false), command: THINK };
  }
  switch (snapshot.state) {
    case PersonaState.Idle:
      return event.kind === PersonaEventKind.Start ? begin(name, snapshot) : same(snapshot);
    case PersonaState.Sending:
      return event.kind === PersonaEventKind.Sent ? afterSent(name, options, snapshot, event.turnId) : same(snapshot);
    case PersonaState.Following:
      if (event.kind !== PersonaEventKind.Followed) return same(snapshot);
      // The lead turn ended: the orch persona now waits for the children, or stops when the turn did not end in time.
      if (name === PersonaName.Orch) return event.timedOut ? same(stopped(snapshot, StopReason.Done)) : act(snapshot, 0, snapshot.turnId);
      return { snapshot: thinking(snapshot, !event.timedOut), command: THINK };
    case PersonaState.Acting:
      return afterAct(name, options, snapshot, event);
    case PersonaState.Thinking:
      return event.kind === PersonaEventKind.Thought ? begin(name, snapshot) : same(snapshot);
  }
}

/** The first step of a cycle: an action for a persona that needs no turn, else a send. */
function begin(name: PersonaName, from: Counters): Step {
  return startsWithAct(name) ? act(from, 0, null) : { snapshot: sending(from), command: SEND };
}

function follow(from: Counters, turnId: string): Step {
  return { snapshot: { state: PersonaState.Following, turnId, failures: from.failures, cycles: from.cycles }, command: { kind: PersonaCommandKind.Follow, turnId } };
}

function act(from: Counters, done: number, turnId: string | null): Step {
  return { snapshot: { state: PersonaState.Acting, done, turnId, failures: from.failures, cycles: from.cycles }, command: { kind: PersonaCommandKind.Act, index: done, turnId } };
}

function poll(from: Counters, done: number, turnId: string | null): Step {
  return { snapshot: { state: PersonaState.Acting, done, turnId, failures: from.failures, cycles: from.cycles }, command: { kind: PersonaCommandKind.Poll, attempt: done } };
}

function afterSent(name: PersonaName, options: PersonaOptions, from: Extract<PersonaSnapshot, { state: typeof PersonaState.Sending }>, turnId: string | null): Step {
  const lastTurn = turnId ?? from.turnId;
  switch (name) {
    case PersonaName.Typist:
      // A turn that did not start was queued behind an older one: do not wait for it.
      return turnId === null ? { snapshot: thinking(from, true), command: THINK } : follow(from, turnId);
    case PersonaName.Spammer: {
      const sent = from.sent + 1;
      if (sent < options.burst) return { snapshot: { ...from, sent, turnId: lastTurn }, command: SEND };
      return act(from, 0, lastTurn);
    }
    case PersonaName.Fanout:
      return turnId === null ? { snapshot: thinking(from, true), command: THINK } : act(from, 0, turnId);
    case PersonaName.Answerer:
      return turnId === null ? { snapshot: thinking(from, true), command: THINK } : poll(from, 0, turnId);
    case PersonaName.Orch:
      return turnId === null ? same(stopped(from, StopReason.Broken)) : follow(from, turnId);
    case PersonaName.Churner:
      // The session is deleted after the send, with the turn running or after it ended.
      return turnId === null ? { snapshot: thinking(from, true), command: THINK } : act(from, 0, turnId);
    case PersonaName.Reader:
    case PersonaName.Tabber:
    case PersonaName.Gitter:
      // These personas never send: a stale sent event changes nothing.
      return same(from);
  }
}

function afterAct(name: PersonaName, options: PersonaOptions, from: Extract<PersonaSnapshot, { state: typeof PersonaState.Acting }>, event: PersonaEvent): Step {
  switch (name) {
    case PersonaName.Spammer:
    case PersonaName.Reader:
    case PersonaName.Tabber:
    case PersonaName.Gitter:
      if (event.kind !== PersonaEventKind.Acted) return same(from);
      return event.more ? act(from, from.done + 1, from.turnId) : { snapshot: thinking(from, true), command: THINK };
    case PersonaName.Fanout:
      if (event.kind !== PersonaEventKind.Acted) return same(from);
      return from.turnId === null ? { snapshot: thinking(from, true), command: THINK } : follow(from, from.turnId);
    case PersonaName.Answerer: {
      if (event.kind !== PersonaEventKind.Polled) return same(from);
      const next = from.done + 1;
      // Beside an orch lead (no answer checks) the answerer also answers the asks of the sub-agents: it keeps polling until maxPolls. Otherwise one answered ask, or no ask after maxPolls polls: wait for the end of the own turn.
      if ((event.found && options.answerChecks) || next >= options.maxPolls) return from.turnId === null ? { snapshot: thinking(from, true), command: THINK } : follow(from, from.turnId);
      return poll(from, next, from.turnId);
    }
    case PersonaName.Churner:
      return event.kind === PersonaEventKind.Acted ? { snapshot: thinking(from, true), command: THINK } : same(from);
    case PersonaName.Orch:
      return event.kind === PersonaEventKind.Acted ? same(stopped(from, StopReason.Done)) : same(from);
    case PersonaName.Typist:
      return same(from);
  }
}

// --- seeded draws -----------------------------------------------------------

export type Rng = () => number;
export const personaRng = (seed: string | number, id: string): Rng => mulberry32(`${seed}:${id}`);
export const drawMs = (rng: Rng, range: Range): number => Math.round(range.minMs + rng() * Math.max(0, range.maxMs - range.minMs));
export const pick = <T>(rng: Rng, items: readonly T[]): T | undefined => (items.length === 0 ? undefined : items[Math.min(items.length - 1, Math.floor(rng() * items.length))]);

// --- the persona table ------------------------------------------------------

export type PersonaRow = { readonly name: PersonaName; readonly count: number; readonly options: PersonaOptions };

/** Parses `typist=2,spammer=1`. A bare name counts as one. Throws on an unknown name or a count that is not a whole number from 0. */
export function parsePersonaTable(text: string, overrides: Partial<Record<PersonaName, Partial<PersonaOptions>>> = {}): PersonaRow[] {
  const rows: PersonaRow[] = [];
  for (const part of text.split(",").map((p) => p.trim()).filter((p) => p !== "")) {
    const [rawName = "", rawCount] = part.split("=");
    const name = PERSONA_NAMES.find((candidate) => candidate === rawName.trim());
    if (name === undefined) throw new Error(`unknown persona "${rawName}"; known: ${PERSONA_NAMES.join(", ")}`);
    const count = rawCount === undefined ? 1 : Number(rawCount);
    if (!Number.isInteger(count) || count < 0) throw new Error(`bad count for persona ${name}: "${rawCount}"`);
    rows.push({ name, count, options: { ...DEFAULT_PERSONA_OPTIONS[name], ...overrides[name] } });
  }
  return rows;
}

// --- the scripts the personas send -----------------------------------------

export const SCRIPT_CHAT = { script: "chat" } as const;
export const SCRIPT_FANOUT = { script: "fanout" } as const;
/** The control line of the orchestrator lead: `children` sub-agents (0: the script default), `askShare` of them ask a question first. */
export const scriptOrch = (children: number, askShare: number): Record<string, unknown> => ({ script: "orch", ...(children > 0 ? { children } : {}), askShare });
/** No default script asks a question: this one calls the question tool once, then ends the turn. */
export const SCRIPT_ASK = {
  steps: [
    {
      tools: [
        {
          name: ASK_USER_QUESTION,
          input: STRESS_ASK_INPUT,
        },
      ],
    },
    { text: "thanks" },
  ],
  then: StressContinue.Stop,
} as const;

// --- the runner -------------------------------------------------------------

export type PersonaStats = {
  turnsCompleted: number;
  turnsFailed: number;
  turnsStale: number;
  sent: number;
  /** A refusal of a call that may race (cancel, withdraw, move, answer): expected. */
  tolerated: number;
  /** A failure of a call that must work, or a refusal that did not come. */
  unexpected: number;
  /** Answerer: refusals seen for a wrong-kind answer and for a second answer. */
  refusals: number;
  /** Tabber: gap markers seen after a reconnect with a cursor. */
  gaps: number;
  /** Orch: milliseconds from the send of the lead turn to the end of the last child (or to the stale end). */
  orchWallMs: number;
  /** Orch: sub-agent jobs the lead started, and how many of them succeeded (the others failed, were cancelled, got lost or still ran at the end). */
  childrenSeen: number;
  childrenDone: number;
};

export const emptyStats = (): PersonaStats => ({ turnsCompleted: 0, turnsFailed: 0, turnsStale: 0, sent: 0, tolerated: 0, unexpected: 0, refusals: 0, gaps: 0, orchWallMs: 0, childrenSeen: 0, childrenDone: 0 });

export type PersonaDeps = {
  readonly driver: Driver;
  readonly signal: AbortSignal;
  readonly seed: string | number;
  readonly log?: (line: string) => void;
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  readonly followTimeoutMs?: number;
  /** What the run prepared for the personas that need it (Stress.ts fills it). */
  readonly world?: PersonaWorld;
};

export type PersonaWorld = {
  /** Sessions with a long seeded transcript (reader). */
  readonly transcriptSessionIds: readonly string[];
  /** Folders of git repos (gitter). */
  readonly repoPaths: readonly string[];
};

export type PersonaReport = { readonly id: string; readonly name: PersonaName; readonly final: PersonaSnapshot; readonly stats: PersonaStats };

const ABORTED = Symbol("aborted");

/** The result of a call, or a rejection as soon as the signal aborts: a call in flight must not hold a stopping persona. */
function raceAbort<T>(call: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(ABORTED);
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(ABORTED);
    signal.addEventListener("abort", onAbort, { once: true });
    call.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

export function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done(): void {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });
}

/** The wire state of a job that has not ended (`JobState` of the protocol). */
const JOB_RUNNING = "running";
const DRAIN_TIMEOUT_MS = 20_000;
const POLL_PAUSE_MS = 150;

/** Runs one persona until its signal aborts or it stops by itself. Never throws. */
export async function runPersona(id: string, name: PersonaName, options: PersonaOptions, deps: PersonaDeps): Promise<PersonaReport> {
  const { driver, signal } = deps;
  const rng = personaRng(deps.seed, id);
  const log = deps.log ?? ((line: string) => console.error(line));
  const sleep = deps.sleep ?? abortableSleep;
  const stats = emptyStats();
  let sessionId: string | undefined;
  let answered = 0;
  let orchStartedAt: number | undefined;

  // Tolerated: a refusal from the host (an AgentError) of a call that races with the turn. Anything else is unexpected.
  async function tolerant<T>(run: () => Promise<T>): Promise<T | undefined> {
    try {
      return await run();
    } catch (error) {
      if (isAgentError(error)) stats.tolerated += 1;
      else stats.unexpected += 1;
      return undefined;
    }
  }

  const world: PersonaWorld = deps.world ?? { transcriptSessionIds: [], repoPaths: [] };
  const drawCount = (range: CountRange): number => range.min + Math.floor(rng() * (range.max - range.min + 1));
  let projectId: string | undefined;
  let workspaces: string[] = [];
  let gitCycle = 0;
  let streamCursors: { sessionId: string | null; turnId: string | null; cursor: string | null }[] = [];

  const ensureSession = async (): Promise<string> => (sessionId ??= (await driver.createSession({ title: id, ...(name === PersonaName.Orch ? { agent: ORCH_LEAD_AGENT } : {}) })).id);

  async function send(): Promise<PersonaEvent> {
    // The churner makes a new session in every cycle: the last one was deleted.
    const session = await ensureSession();
    const control = name === PersonaName.Fanout ? SCRIPT_FANOUT : name === PersonaName.Answerer ? SCRIPT_ASK : name === PersonaName.Orch ? scriptOrch(options.children, options.askShare) : SCRIPT_CHAT;
    orchStartedAt ??= performance.now();
    const started = await driver.startScript(session, control, id);
    stats.sent += 1;
    return { kind: PersonaEventKind.Sent, turnId: started.turnId };
  }

  async function follow(turnId: string): Promise<PersonaEvent> {
    const followed = await driver.followTurn(await ensureSession(), turnId, deps.followTimeoutMs ?? (name === PersonaName.Orch ? options.childTimeoutMs : undefined));
    if (followed.timedOut) {
      stats.turnsStale += 1;
      if (name === PersonaName.Orch) stats.orchWallMs = Math.round(performance.now() - (orchStartedAt ?? performance.now()));
    } else if (followed.state === WireTurnState.Failed) {
      stats.turnsFailed += 1;
      stats.unexpected += 1;
    } else stats.turnsCompleted += 1;
    return { kind: PersonaEventKind.Followed, timedOut: followed.timedOut };
  }

  async function actSpammer(index: number, turnId: string | null): Promise<PersonaEvent> {
    const session = await ensureSession();
    const action = SPAMMER_ACTIONS[index];
    const more = index + 1 < SPAMMER_ACTIONS.length;
    if (action === "withdraw" || action === "move") {
      const queue = await tolerant(() => driver.queueList(session));
      const target = queue === undefined ? undefined : pick(rng, queue.requestIds);
      if (queue !== undefined && target !== undefined) {
        if (action === "withdraw") await tolerant(() => driver.queueWithdraw(session, target));
        else await tolerant(() => driver.queueMove(session, target, queue.requestIds.find((other) => other !== target) ?? null));
      }
    } else if (action === "cancel") {
      if (turnId !== null) await tolerant(() => driver.cancelTurn(session, turnId));
    } else {
      const deadline = Date.now() + DRAIN_TIMEOUT_MS;
      while (!signal.aborted && Date.now() < deadline) {
        const queue = await tolerant(() => driver.queueList(session));
        if (queue === undefined || queue.depth === 0) break;
        await sleep(POLL_PAUSE_MS * 2, signal);
      }
    }
    return { kind: PersonaEventKind.Acted, more };
  }

  async function actFanout(): Promise<PersonaEvent> {
    const session = await ensureSession();
    // Watch the jobs of the session until the children are listed (bounded), then cancel half of them.
    const deadline = Date.now() + 5000;
    let jobs = await driver.jobsList(session);
    while (jobs.length < 3 && !signal.aborted && Date.now() < deadline) {
      await sleep(POLL_PAUSE_MS, signal);
      jobs = await driver.jobsList(session);
    }
    for (const job of jobs.slice(0, Math.floor(jobs.length / 2))) await tolerant(() => driver.jobCancel(job.id));
    return { kind: PersonaEventKind.Acted, more: false };
  }

  /** The lead turn can finish before its child sessions finish. Measure through the last child. */
  async function actOrch(): Promise<PersonaEvent> {
    const session = await ensureSession();
    const expected = options.children || STRESS_ORCH_DEFAULT_CHILDREN;
    const deadline = Date.now() + options.childTimeoutMs;
    let children = await driver.childSessions(session);
    const unfinished = (): boolean => children.length < expected || children.some((child) => child.endedAt === null);
    while (unfinished() && !signal.aborted && Date.now() < deadline) {
      await sleep(POLL_PAUSE_MS, signal);
      children = await driver.childSessions(session);
    }
    stats.childrenSeen = children.length;
    stats.childrenDone = children.filter((child) => child.turnState === WireTurnState.FinalAnswer).length;
    if (unfinished() && !signal.aborted) {
      stats.turnsStale += 1;
      log(`STALE: orch ${id}: ${children.filter((child) => child.endedAt !== null).length} of ${expected} children ended in ${options.childTimeoutMs} ms`);
    }
    stats.orchWallMs = Math.round(performance.now() - (orchStartedAt ?? performance.now()));
    return { kind: PersonaEventKind.Acted, more: false };
  }

  /** The answer modes in order: the first answer first with the wrong kind, the second answered twice. */
  async function answerOne(): Promise<boolean> {
    const waiting = await driver.metrics.time("approvals.waiting", () => driver.client.approvals.waiting({}));
    const item = pick(rng, waiting.items);
    if (item === undefined) return false;
    await sleep(drawMs(rng, options.answerDelay), signal);
    const wrongKind = options.answerChecks && answered === 0;
    const twice = options.answerChecks && answered === 1;
    answered += 1;
    const isQuestion = item.kind === "question";
    const sessionIdOf = item.sessionId;
    // As the app does: the ask of a sub-agent is escalated to the root session and is answered there (approvals.answer); a held turn ask has no such record (ask_not_found) and takes turns.answer.
    const call = (body: { approved?: boolean; replies?: { questionId: string; chosen: string[] }[] }) =>
      driver.metrics.time("turns.answer", async () => {
        try {
          return await driver.client.approvals.answer({ sessionId: sessionIdOf, askId: item.askId, ...body });
        } catch (error) {
          if (!isAgentError(error) || error.code !== WireErrorCode.AskNotFound) throw error;
          return await driver.client.turns.answer({ sessionId: sessionIdOf, turnId: item.turnId, askId: item.askId, ...body });
        }
      });
    if (wrongKind) {
      // A question needs replies and an approval needs `approved`: the answer of the other kind must be refused.
      const refused = await refusal(() => call(isQuestion ? { approved: true } : { replies: [{ questionId: "q1", chosen: ["a"] }] }));
      if (!refused) stats.unexpected += 1;
    }
    const right = () => call(isQuestion ? { replies: [{ questionId: "q1", chosen: ["a"] }] } : { approved: true });
    await tolerant(right);
    // A second answer is refused, or acknowledged as already held (the call is idempotent): neither may fail the host.
    if (twice) await refusal(right);
    return true;
  }

  async function refusal(run: () => Promise<unknown>): Promise<boolean> {
    try {
      await run();
      return false;
    } catch (error) {
      if (!isAgentError(error)) return false;
      stats.refusals += 1;
      return true;
    }
  }

  /** Walks a seeded transcript from the newest turn back, then pages the session list, then searches the history. */
  async function actReader(index: number): Promise<PersonaEvent> {
    const more = index + 1 < READER_ACTIONS.length;
    const action = READER_ACTIONS[index];
    if (action === "transcript") {
      const target = pick(rng, world.transcriptSessionIds);
      if (target !== undefined) {
        let cursor: string | undefined;
        for (let page = 0; page < options.pageDepth && !signal.aborted; page += 1) {
          const got = await driver.transcriptPage(target, options.pageSize, cursor);
          if (got.nextCursor === null) break;
          cursor = got.nextCursor;
        }
      }
    } else if (action === "list") {
      let cursor: string | undefined;
      for (let page = 0; page < options.pageDepth && !signal.aborted; page += 1) {
        const got = await driver.sessionsPage(options.pageSize, cursor);
        if (got.nextCursor === null) break;
        cursor = got.nextCursor;
      }
    } else await driver.searchHistory("stress");
    return { kind: PersonaEventKind.Acted, more };
  }

  /** Opens streams and drops them at once without waiting for the end of the feed, then resumes them after their last cursor. */
  async function actTabber(index: number): Promise<PersonaEvent> {
    const more = index + 1 < TABBER_ACTIONS.length;
    if (TABBER_ACTIONS[index] === "open_drop") {
      const session = await ensureSession();
      const started = await driver.startScript(session, SCRIPT_CHAT, id);
      stats.sent += 1;
      const taps = Array.from({ length: drawCount(options.streams) }, (_, n) =>
        n % 2 === 0 || started.turnId === null ? { sessionId: null, turnId: null, tap: driver.watchSessions() } : { sessionId: session, turnId: started.turnId, tap: driver.followFeed(session, started.turnId) },
      );
      await sleep(POLL_PAUSE_MS * 2, signal);
      streamCursors = [];
      for (const { sessionId: watched, turnId, tap } of taps) {
        const cursor = tap.cursor();
        await tap.kill();
        streamCursors.push({ sessionId: watched, turnId, cursor });
      }
      // Events happen while the tabs are gone: the resume must replay them or show a gap marker.
      await driver.startScript(session, SCRIPT_CHAT, id).then(() => (stats.sent += 1));
    } else {
      const taps = streamCursors.map(({ sessionId: watched, turnId, cursor }) =>
        watched !== null && turnId !== null ? driver.followFeed(watched, turnId, cursor ?? undefined) : driver.watchSessions(cursor ?? undefined),
      );
      await sleep(POLL_PAUSE_MS * 3, signal);
      for (const tap of taps) {
        await tap.kill();
        stats.gaps += tap.gaps();
      }
      streamCursors = [];
    }
    return { kind: PersonaEventKind.Acted, more };
  }

  /** Makes workspaces on a repo fixture, polls their status, removes them. */
  async function actGitter(index: number): Promise<PersonaEvent> {
    const more = index + 1 < GITTER_ACTIONS.length;
    const action = GITTER_ACTIONS[index];
    if (action === "create") {
      const repo = pick(rng, world.repoPaths);
      if (repo === undefined) throw new Error("no repo fixture");
      projectId ??= (await driver.createProject(`stress-${id}`, [repo])).id;
      const wanted = 1 + Math.floor(rng() * Math.max(1, options.workspacesMax));
      workspaces = [];
      for (let n = 0; n < wanted && !signal.aborted; n += 1) workspaces.push((await driver.createWorkspace(projectId, `${id}-c${gitCycle}-w${n + 1}`.toLowerCase())).name);
      gitCycle += 1;
    } else if (action === "poll" && projectId !== undefined) {
      for (let round = 0; round < options.pollRounds && !signal.aborted; round += 1) {
        await driver.workspacesList(projectId);
        await driver.workspacesStatus(projectId);
        await sleep(options.pollMs, signal);
      }
    } else if (projectId !== undefined) {
      for (const name of workspaces) await tolerant(() => driver.removeWorkspace(projectId!, name));
      workspaces = [];
    }
    return { kind: PersonaEventKind.Acted, more };
  }

  /** Deletes the session of the cycle: half of the time while its turn runs, else after the turn ended. */
  async function actChurner(turnId: string | null): Promise<PersonaEvent> {
    const session = await ensureSession();
    const running = rng() < 0.5;
    if (!running && turnId !== null) await follow(turnId);
    sessionId = undefined;
    // A delete under a running turn may race with its end: a refusal is tolerated. After the end it must work.
    if (running) await tolerant(() => driver.deleteSession(session));
    else await driver.deleteSession(session);
    return { kind: PersonaEventKind.Acted, more: false };
  }

  async function execute(command: PersonaCommand): Promise<PersonaEvent> {
    switch (command.kind) {
      case PersonaCommandKind.Send:
        return send();
      case PersonaCommandKind.Follow:
        return follow(command.turnId);
      case PersonaCommandKind.Act:
        switch (name) {
          case PersonaName.Spammer:
            return actSpammer(command.index, command.turnId);
          case PersonaName.Reader:
            return actReader(command.index);
          case PersonaName.Tabber:
            return actTabber(command.index);
          case PersonaName.Gitter:
            return actGitter(command.index);
          case PersonaName.Churner:
            return actChurner(command.turnId);
          case PersonaName.Orch:
            return actOrch();
          default:
            return actFanout();
        }
      case PersonaCommandKind.Poll: {
        const found = await answerOne();
        if (!found) await sleep(POLL_PAUSE_MS, signal);
        return { kind: PersonaEventKind.Polled, found };
      }
      case PersonaCommandKind.Think:
        await sleep(drawMs(rng, options.think), signal);
        return { kind: PersonaEventKind.Thought };
      case PersonaCommandKind.None:
        return { kind: PersonaEventKind.Stop };
    }
  }

  const missing = name === PersonaName.Reader && world.transcriptSessionIds.length === 0 ? "seeded transcript sessions" : name === PersonaName.Gitter && world.repoPaths.length === 0 ? "a repo fixture" : null;
  if (missing !== null) {
    log(`persona ${id}: needs ${missing}, which this run did not prepare: stopping`);
    return { id, name, final: stopped(INITIAL_SNAPSHOT, StopReason.Broken), stats };
  }

  let current: Step = stepPersona(name, options, INITIAL_SNAPSHOT, { kind: PersonaEventKind.Start });
  while (current.snapshot.state !== PersonaState.Stopped) {
    if (signal.aborted) {
      current = stepPersona(name, options, current.snapshot, { kind: PersonaEventKind.Stop });
      break;
    }
    let event: PersonaEvent;
    try {
      event = await raceAbort(execute(current.command), signal);
    } catch (error) {
      if (signal.aborted) {
        current = stepPersona(name, options, current.snapshot, { kind: PersonaEventKind.Stop });
        break;
      }
      stats.unexpected += 1;
      log(`persona ${id}: ${current.command.kind} failed: ${error instanceof Error ? error.message : String(error)}`);
      event = { kind: PersonaEventKind.Failed };
    }
    current = stepPersona(name, options, current.snapshot, event);
    if (current.command.kind === PersonaCommandKind.None && current.snapshot.state !== PersonaState.Stopped) {
      log(`persona ${id}: no command in phase ${current.snapshot.state}`);
      current = { snapshot: stopped(current.snapshot, StopReason.Broken), command: NONE };
    }
  }
  return { id, name, final: current.snapshot, stats };
}

export function totalStats(reports: readonly PersonaReport[]): PersonaStats {
  const total = emptyStats();
  for (const report of reports) for (const key of Object.keys(total) as (keyof PersonaStats)[]) total[key] += report.stats[key];
  return total;
}
