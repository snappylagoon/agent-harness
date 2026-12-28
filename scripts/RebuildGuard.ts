// The guard of a rebuild or relaunch of the desktop app (docs/APP_REBUILD.md, "Running turns").
// A relaunch stops the app, its engine and the CLIs below it, so a running turn is lost. The guard lists the running turns first and
// waits, asks, or refuses. It never stops a process itself: the caller does that only when `proceed(status)` is true.
//
//   state      event                       next
//   scanning   scanned, no turn            clear
//   scanning   scanned, turns              blocked
//   scanning   scan failed                 unknown      (the turns cannot be listed, so none is assumed absent)
//   blocked    force                       forced
//   blocked    wait (until)                waiting
//   blocked    declined                    canceled
//   blocked    no one to ask               refused (non_interactive)
//   waiting    tick, no turn               clear
//   waiting    tick, turns, in time        waiting
//   waiting    tick, turns, out of time    refused (wait_timeout)
//   waiting    force / declined            forced / canceled
//   unknown    force / declined / no one   forced / canceled / refused (unreadable)
//   clear, forced, canceled, refused       end states: every later event changes nothing (a stale event)
import { existsSync } from "node:fs";
import { join } from "node:path";
import { SessionTurnState } from "@agent-harness/sessions/records/index";
import type { Running } from "./StopStaleDesktop";

export const FORCE_FLAG = "--force-stop-turns";
export const WAIT_FLAG = "--wait-for-turns";
export const FORCE_ENV = "AGENT_HARNESS_FORCE_STOP_TURNS";
export const WAIT_ENV = "AGENT_HARNESS_WAIT_FOR_TURNS";
export const DEFAULT_WAIT_MINUTES = 30;
export const POLL_MS = 5_000;
export const REFUSED_EXIT_CODE = 4;

/** The turn states a relaunch would cut off: it works, waits for a tool, or waits for an approval a person may be giving. */
export const LIVE_TURN_STATES: readonly SessionTurnState[] = [SessionTurnState.Running, SessionTurnState.AwaitingTool, SessionTurnState.AwaitingApproval];

export type LiveTurn = {
  readonly id: string;
  readonly sessionId: string;
  readonly title: string | null;
  readonly state: string;
  readonly harness: string | null;
  readonly model: string | null;
  readonly startedAt: number | null;
};

export const GuardState = {
  Scanning: "scanning",
  Clear: "clear",
  Blocked: "blocked",
  Waiting: "waiting",
  Unknown: "unknown",
  Forced: "forced",
  Canceled: "canceled",
  Refused: "refused",
} as const;
export type GuardState = (typeof GuardState)[keyof typeof GuardState];

export const RefusalReason = { NonInteractive: "non_interactive", WaitTimeout: "wait_timeout", Unreadable: "unreadable" } as const;
export type RefusalReason = (typeof RefusalReason)[keyof typeof RefusalReason];

export type GuardStatus =
  | { readonly state: typeof GuardState.Scanning }
  | { readonly state: typeof GuardState.Clear }
  | { readonly state: typeof GuardState.Blocked; readonly turns: readonly LiveTurn[] }
  | { readonly state: typeof GuardState.Waiting; readonly turns: readonly LiveTurn[]; readonly until: number }
  | { readonly state: typeof GuardState.Unknown; readonly why: string }
  | { readonly state: typeof GuardState.Forced; readonly turns: readonly LiveTurn[] }
  | { readonly state: typeof GuardState.Canceled; readonly turns: readonly LiveTurn[] }
  | { readonly state: typeof GuardState.Refused; readonly reason: RefusalReason; readonly turns: readonly LiveTurn[]; readonly why: string };

export const GuardEventKind = { Scanned: "scanned", ScanFailed: "scan_failed", Force: "force", Wait: "wait", Declined: "declined", NoOneToAsk: "no_one_to_ask", Tick: "tick" } as const;
export type GuardEventKind = (typeof GuardEventKind)[keyof typeof GuardEventKind];

export type GuardEvent =
  | { readonly kind: typeof GuardEventKind.Scanned; readonly turns: readonly LiveTurn[] }
  | { readonly kind: typeof GuardEventKind.ScanFailed; readonly why: string }
  | { readonly kind: typeof GuardEventKind.Force }
  | { readonly kind: typeof GuardEventKind.Wait; readonly until: number }
  | { readonly kind: typeof GuardEventKind.Declined }
  | { readonly kind: typeof GuardEventKind.NoOneToAsk }
  | { readonly kind: typeof GuardEventKind.Tick; readonly turns: readonly LiveTurn[]; readonly now: number };

export const SCANNING: GuardStatus = { state: GuardState.Scanning };

/** The one owner of the transitions. An event that does not fit the state changes nothing. */
export function stepGuard(status: GuardStatus, event: GuardEvent): GuardStatus {
  switch (status.state) {
    case GuardState.Scanning:
      if (event.kind === GuardEventKind.Scanned) return event.turns.length === 0 ? { state: GuardState.Clear } : { state: GuardState.Blocked, turns: event.turns };
      if (event.kind === GuardEventKind.ScanFailed) return { state: GuardState.Unknown, why: event.why };
      return status;
    case GuardState.Blocked:
      switch (event.kind) {
        case GuardEventKind.Force:
          return { state: GuardState.Forced, turns: status.turns };
        case GuardEventKind.Wait:
          return { state: GuardState.Waiting, turns: status.turns, until: event.until };
        case GuardEventKind.Declined:
          return { state: GuardState.Canceled, turns: status.turns };
        case GuardEventKind.NoOneToAsk:
          return { state: GuardState.Refused, reason: RefusalReason.NonInteractive, turns: status.turns, why: "nobody can be asked" };
        default:
          return status;
      }
    case GuardState.Waiting:
      switch (event.kind) {
        case GuardEventKind.Tick:
          if (event.turns.length === 0) return { state: GuardState.Clear };
          if (event.now >= status.until) return { state: GuardState.Refused, reason: RefusalReason.WaitTimeout, turns: event.turns, why: "the turns did not end in time" };
          return { state: GuardState.Waiting, turns: event.turns, until: status.until };
        case GuardEventKind.Force:
          return { state: GuardState.Forced, turns: status.turns };
        case GuardEventKind.Declined:
          return { state: GuardState.Canceled, turns: status.turns };
        default:
          return status;
      }
    case GuardState.Unknown:
      switch (event.kind) {
        case GuardEventKind.Force:
          return { state: GuardState.Forced, turns: [] };
        case GuardEventKind.Declined:
          return { state: GuardState.Canceled, turns: [] };
        case GuardEventKind.NoOneToAsk:
          return { state: GuardState.Refused, reason: RefusalReason.Unreadable, turns: [], why: status.why };
        default:
          return status;
      }
    case GuardState.Clear:
    case GuardState.Forced:
    case GuardState.Canceled:
    case GuardState.Refused:
      return status;
    default: {
      const never: never = status;
      throw new Error(`unknown guard state: ${JSON.stringify(never)}`);
    }
  }
}

/** The caller may stop the app only in these states. */
export const proceed = (status: GuardStatus): boolean => status.state === GuardState.Clear || status.state === GuardState.Forced;

export const ageText = (ms: number): string => {
  const minutes = Math.floor(ms / 60_000);
  return minutes < 1 ? "under a minute" : minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
};

const plural = (count: number, one: string, many: string): string => (count === 1 ? one : many);

export function listTurns(turns: readonly LiveTurn[], now: number): string[] {
  return turns.map((turn) => {
    const what = [turn.harness, turn.model].filter((part) => part !== null && part !== "").join(" ");
    const since = turn.startedAt === null ? "" : `, started ${ageText(now - turn.startedAt)} ago`;
    return `  - ${turn.title ?? `session ${turn.sessionId.slice(0, 8)}`} (${turn.state}${what === "" ? "" : `, ${what}`}${since})`;
  });
}

/** The words of an end state, for the console or a log. Empty for a state that lets the caller go on without a word. */
export function describeGuard(status: GuardStatus, now: number): string[] {
  switch (status.state) {
    case GuardState.Scanning:
    case GuardState.Clear:
    case GuardState.Blocked:
    case GuardState.Waiting:
      return [];
    case GuardState.Unknown:
      return [`desktop: the running turns could not be listed (${status.why}).`];
    case GuardState.Forced:
      return [`desktop: ${FORCE_FLAG} given: stopping the app${status.turns.length === 0 ? " without a list of its turns" : ` and ${status.turns.length} running ${plural(status.turns.length, "turn", "turns")}`}.`];
    case GuardState.Canceled:
      return ["desktop: left running; nothing was stopped."];
    case GuardState.Refused: {
      const count = status.turns.length;
      const head =
        status.reason === RefusalReason.Unreadable
          ? `desktop: not stopping the app: its running turns could not be listed (${status.why}). Quit the app yourself, or add ${FORCE_FLAG} to stop it anyway.`
          : status.reason === RefusalReason.WaitTimeout
            ? `desktop: not stopping the app: ${count} ${plural(count, "turn is", "turns are")} still running after the wait. Wait longer with ${WAIT_FLAG}=<minutes>, or add ${FORCE_FLAG} to stop ${plural(count, "it", "them")}.`
            : `desktop: not stopping the app: ${count} ${plural(count, "turn is", "turns are")} running and nobody can be asked here. Wait with ${WAIT_FLAG}[=<minutes>], or add ${FORCE_FLAG} (or set ${FORCE_ENV}=1) to stop ${plural(count, "it", "them")}.`;
      return [head, ...listTurns(status.turns, now)];
    }
    default: {
      const never: never = status;
      throw new Error(`unknown guard state: ${JSON.stringify(never)}`);
    }
  }
}

export type GuardOptions = {
  readonly force: boolean;
  /** Wait at most this long for the turns to end; null means do not wait on your own. */
  readonly waitMs: number | null;
  readonly interactive: boolean;
};

export type GuardPorts = {
  /** True when an app, engine or CLI of this checkout is running, which means its turns are live. */
  engineAlive(): boolean;
  /** The live turns; throws when they cannot be read. */
  readTurns(): readonly LiveTurn[];
  /** One answer line, or null at the end of the input. Only called when `interactive`. */
  ask(question: string): Promise<string | null>;
  sleep(ms: number): Promise<void>;
  now(): number;
  log(line: string): void;
  /** True when the caller was told to stop (a cancel file); the guard then ends as canceled. */
  canceled?(): boolean;
  /** True when the person chose to stop the turns while the guard waits; the guard then ends as forced. */
  forced?(): boolean;
};

const QUESTION = "[w] wait for them to end, [f] stop them anyway, [c] cancel (default c): ";
const UNKNOWN_QUESTION = "[f] stop the app anyway, [c] cancel (default c): ";

export function parseGuardOptions(argv: readonly string[], env: Readonly<Record<string, string | undefined>>, interactive: boolean): GuardOptions {
  const force = argv.includes(FORCE_FLAG) || env[FORCE_ENV] === "1";
  const named = argv.find((arg) => arg === WAIT_FLAG || arg.startsWith(`${WAIT_FLAG}=`));
  const text = named === undefined ? env[WAIT_ENV] : named.includes("=") ? named.slice(named.indexOf("=") + 1) : String(DEFAULT_WAIT_MINUTES);
  const minutes = text === undefined || text === "" ? null : Number(text);
  const waitMs = minutes !== null && Number.isFinite(minutes) && minutes >= 0 ? minutes * 60_000 : null;
  return { force, waitMs, interactive };
}

/** Lists the running turns and decides: go on, wait, ask, or refuse. Never stops anything. */
export async function runGuard(options: GuardOptions, ports: GuardPorts): Promise<GuardStatus> {
  let status: GuardStatus = SCANNING;
  const apply = (event: GuardEvent): void => {
    status = stepGuard(status, event);
  };
  const scan = (): readonly LiveTurn[] | string => {
    try {
      const turns = ports.readTurns();
      // A row left by a crashed app is not a running turn: recovery closes it when the next app starts.
      return turns.length > 0 && !ports.engineAlive() ? [] : turns;
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  };
  const first = scan();
  apply(typeof first === "string" ? { kind: GuardEventKind.ScanFailed, why: first } : { kind: GuardEventKind.Scanned, turns: first });
  if (status.state === GuardState.Blocked) {
    ports.log(`desktop: ${status.turns.length} agent ${plural(status.turns.length, "turn is", "turns are")} running:`);
    for (const line of listTurns(status.turns, ports.now())) ports.log(line);
  }
  if (status.state === GuardState.Blocked || status.state === GuardState.Unknown) {
    const blocked = status.state === GuardState.Blocked;
    if (options.force) apply({ kind: GuardEventKind.Force });
    else if (blocked && options.waitMs !== null) apply({ kind: GuardEventKind.Wait, until: ports.now() + options.waitMs });
    else if (!options.interactive) apply({ kind: GuardEventKind.NoOneToAsk });
    else {
      const prefix = status.state === GuardState.Unknown ? `The running turns could not be listed (${status.why}). ` : "";
      const answer = ((await ports.ask(prefix + (blocked ? QUESTION : UNKNOWN_QUESTION))) ?? "c").trim().toLowerCase();
      if (answer.startsWith("f")) apply({ kind: GuardEventKind.Force });
      else if (answer.startsWith("w") && blocked) apply({ kind: GuardEventKind.Wait, until: ports.now() + (options.waitMs ?? DEFAULT_WAIT_MINUTES * 60_000) });
      else apply({ kind: GuardEventKind.Declined });
    }
  }
  let reported = status.state === GuardState.Waiting ? status.turns.length : -1;
  while (status.state === GuardState.Waiting) {
    if (ports.canceled?.() === true) {
      apply({ kind: GuardEventKind.Declined });
      break;
    }
    if (ports.forced?.() === true) {
      apply({ kind: GuardEventKind.Force });
      break;
    }
    await ports.sleep(POLL_MS);
    const read = scan();
    if (typeof read === "string") {
      // A read that failed once is tried again until the wait ends; the turns last seen still count.
      apply({ kind: GuardEventKind.Tick, turns: status.turns, now: ports.now() });
      continue;
    }
    apply({ kind: GuardEventKind.Tick, turns: read, now: ports.now() });
    if (status.state === GuardState.Waiting && status.turns.length !== reported) {
      reported = status.turns.length;
      ports.log(`desktop: waiting for ${reported} running ${plural(reported, "turn", "turns")} to end`);
    }
  }
  for (const line of describeGuard(status, ports.now())) ports.log(line);
  return status;
}

type Rows = { query(sql: string): { all(...args: string[]): unknown[] }; close(): void };

/** The live turns of `<data>/agent.db`, read without writing. An absent file has none. */
export function readLiveTurns(dataDir: string, open: (file: string) => Rows): LiveTurn[] {
  const file = join(dataDir, "agent.db");
  if (!existsSync(file)) return [];
  const db = open(file);
  try {
    const marks = LIVE_TURN_STATES.map(() => "?").join(",");
    const sql = `select t.id as id, t.session_id as sessionId, s.title as title, t.state as state, t.harness as harness, t.model as model, t.started_at as startedAt from session_turns t left join sessions s on s.id = t.session_id where t.state in (${marks}) order by t.started_at`;
    return db.query(sql).all(...LIVE_TURN_STATES) as LiveTurn[];
  } finally {
    db.close();
  }
}

/** Names that mean an app, engine or CLI host of this checkout is alive. The Vite server holds no turn. */
const HOLDERS = ["agent-harness-app.exe", "agent-harness-api.exe", "normal-outer.exe", "owner.exe", "bun.exe"];
export const holdsTurns = (stale: readonly Running[]): boolean => stale.some((one) => HOLDERS.includes(one.name.toLowerCase()));

export async function nativeGuardPorts(dataDir: string, stale: () => readonly Running[]): Promise<GuardPorts> {
  const { Database } = await import("bun:sqlite");
  return {
    engineAlive: () => holdsTurns(stale()),
    readTurns: () => readLiveTurns(dataDir, (file) => new Database(file, { readonly: true })),
    async ask(question) {
      process.stdout.write(question);
      for await (const line of console) return line;
      return null;
    },
    sleep: (ms) => Bun.sleep(ms),
    now: () => Date.now(),
    log: (line) => console.log(line),
  };
}

export const isInteractive = (): boolean => process.stdin.isTTY === true && process.stdout.isTTY === true && process.env.CI === undefined;
