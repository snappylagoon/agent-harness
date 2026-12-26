import { SearchMode } from "@agent-harness/core/SearchMode";
import { AgentError, WireTurnState, asGap, createClient, isAgentError } from "@agent-harness/client-sdk";
import type { AgentClient, EventStream } from "@agent-harness/client-sdk";
import { STRESS_CONTROL_MARKER } from "@agent-harness/plugin-providers/StressScript";

import { MetricsCollector, errorCodeOf } from "./Metrics";

export const DEFAULT_FOLLOW_TIMEOUT_MS = 60_000;
export const DEFAULT_HEALTHY_TIMEOUT_MS = 30_000;
/** The metric name of a followed turn, from its start to the end of its feed. */
export const OP_TURN_COMPLETE = "turn_complete";

export const TERMINAL_TURN_STATES: ReadonlySet<string> = new Set([
  WireTurnState.FinalAnswer,
  WireTurnState.Exhausted,
  WireTurnState.Failed,
  WireTurnState.Canceled,
  WireTurnState.TimedOut,
]);

/** One `@stress {json}` control line for the mock model, then the text. */
export function controlMessage(control: Readonly<Record<string, unknown>>, text = ""): string {
  const line = `${STRESS_CONTROL_MARKER} ${JSON.stringify(control)}`;
  return text === "" ? line : `${line}\n${text}`;
}

export type StartedTurn = { readonly requestId: string; readonly turnId: string | null; readonly queued: boolean };
export type FollowedTurn = { readonly turnId: string; readonly state: string; readonly timedOut: boolean; readonly events: number };
export type DriverOptions = { readonly url: string; readonly token: string; readonly metrics?: MetricsCollector; readonly log?: (line: string) => void };

/** A stream read in the background. `kill` drops it from the client side at once, without waiting for the end of its feed. */
export type StreamTap = {
  cursor(): string | null;
  events(): number;
  gaps(): number;
  kill(): Promise<void>;
  /** Ends when the stream ended, failed or was killed. */
  readonly done: Promise<void>;
};
export type TranscriptPage = { readonly turns: number; readonly nextCursor: string | null };
export type PageOf = { readonly items: number; readonly nextCursor: string | null };

export type Driver = ReturnType<typeof createDriver>;

export function createDriver(options: DriverOptions) {
  const metrics = options.metrics ?? new MetricsCollector();
  const log = options.log ?? ((line: string) => console.error(line));
  const client: AgentClient = createClient({ baseUrl: options.url, token: options.token });
  const timed = <T>(op: string, run: () => Promise<T>): Promise<T> => metrics.time(op, run);

  /** Reads a stream in the background and records its life as one metric of the op name. */
  function tap(op: string, open: (signal: AbortSignal) => EventStream<unknown>): StreamTap {
    const guard = new AbortController();
    let stream: EventStream<unknown> | undefined;
    let events = 0;
    let gaps = 0;
    const start = performance.now();
    const done = (async (): Promise<void> => {
      let code: string | undefined;
      try {
        stream = open(guard.signal);
        for await (const event of stream) {
          events += 1;
          if (asGap(event) !== null) gaps += 1;
        }
      } catch (error) {
        if (!guard.signal.aborted) code = errorCodeOf(error);
      } finally {
        metrics.record(op, performance.now() - start, code);
      }
    })();
    return {
      cursor: () => stream?.cursor ?? null,
      events: () => events,
      gaps: () => gaps,
      async kill() {
        guard.abort();
        await stream?.close().catch(() => undefined);
        await done;
      },
      done,
    };
  }

  async function waitHealthy(timeoutMs = DEFAULT_HEALTHY_TIMEOUT_MS, pollMs = 200): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      try {
        const response = await fetch(`${options.url}/healthz`);
        if (response.ok) return;
      } catch {
      }
      if (Date.now() >= deadline) {
        log("STALE: host health");
        throw new Error("STALE: host health");
      }
      await new Promise((resolve) => setTimeout(resolve, pollMs));
    }
  }

  return {
    client,
    metrics,
    waitHealthy,

    async createProject(name: string, repos?: readonly string[]): Promise<{ id: string }> {
      const project = await timed("projects.create", () => client.projects.create({ name, ...(repos === undefined ? {} : { repos: [...repos] }) }));
      return { id: project.id };
    },

    async createWorkspace(projectId: string, name: string): Promise<{ name: string; path: string }> {
      const made = await timed("projects.workspaces.create", () => client.projects.workspaces.create({ projectId, name }));
      return { name: made.name, path: made.path };
    },

    async createSession(input: { readonly project?: string; readonly workspace?: string; readonly title?: string; readonly agent?: string } = {}): Promise<{ id: string }> {
      const made = await timed("sessions.create", () => client.sessions.create({ ...input }));
      return { id: made.session.id };
    },

    async startTurn(sessionId: string, message: string): Promise<StartedTurn> {
      const started = await timed("turns.start", () => client.turns.start({ sessionId, message }));
      return { requestId: started.request.id, turnId: started.turn?.id ?? null, queued: started.queued };
    },

    /** Starts a turn whose first line is the `@stress` control line for the mock model. */
    startScript(sessionId: string, control: Readonly<Record<string, unknown>>, text = ""): Promise<StartedTurn> {
      return this.startTurn(sessionId, controlMessage(control, text));
    },

    /** Follows a turn to the end of its feed. A feed that does not end in time is aborted and reported as `STALE: <what>`. */
    async followTurn(sessionId: string, turnId: string, timeoutMs = DEFAULT_FOLLOW_TIMEOUT_MS): Promise<FollowedTurn> {
      const guard = new AbortController();
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        guard.abort();
      }, timeoutMs);
      let events = 0;
      const start = performance.now();
      try {
        for await (const _line of client.turns.follow({ sessionId, turnId }, { signal: guard.signal })) events += 1;
      } catch (error) {
        if (!timedOut) {
          metrics.record(OP_TURN_COMPLETE, performance.now() - start, errorCodeOf(error));
          throw error;
        }
      } finally {
        clearTimeout(timer);
      }
      if (timedOut) {
        log(`STALE: turn ${turnId} of session ${sessionId} did not end in ${timeoutMs} ms`);
        metrics.record(OP_TURN_COMPLETE, performance.now() - start, errorCodeOf(new AgentError({ code: "stale", message: "turn did not end" })));
        return { turnId, state: "stale", timedOut: true, events };
      }
      metrics.record(OP_TURN_COMPLETE, performance.now() - start);
      const got = await timed("turns.get", () => client.turns.get({ sessionId, turnId }));
      return { turnId, state: got.turn.state, timedOut: false, events };
    },

    cancelTurn(sessionId: string, turnId?: string, clearQueue = false) {
      return timed("turns.cancel", () => client.turns.cancel({ sessionId, ...(turnId === undefined ? {} : { turnId }), clearQueue }));
    },

    async queueList(sessionId: string): Promise<{ depth: number; requestIds: string[] }> {
      const page = await timed("turns.queue.list", () => client.turns.queue.list({ sessionId }));
      return { depth: page.depth, requestIds: page.items.map((item) => item.id) };
    },

    queueWithdraw(sessionId: string, requestId: string) {
      return timed("turns.queue.withdraw", () => client.turns.queue.withdraw({ sessionId, requestId }));
    },

    /** Moves a queued message before another one; `null` puts it last. */
    queueMove(sessionId: string, requestId: string, beforeRequestId: string | null) {
      return timed("turns.queue.move", () => client.turns.queue.move({ sessionId, requestId, beforeRequestId }));
    },

    async jobsList(sessionId: string) {
      const page = await timed("jobs.list", () => client.jobs.list({ sessionId }));
      return page.items;
    },

    async childSessions(sessionId: string) {
      const page = await timed("sessions.children", () => client.sessions.children({ sessionId }));
      return page.items;
    },

    jobCancel(jobId: string) {
      return timed("jobs.cancel", () => client.jobs.cancel({ jobId }));
    },

    /** Watches the jobs of a session; the caller iterates and closes the stream. */
    jobsWatch(sessionId: string, signal?: AbortSignal) {
      return client.jobs.watch({ sessionId }, signal === undefined ? {} : { signal });
    },

    async approvalsInbox() {
      const page = await timed("approvals.inbox", () => client.approvals.inbox({}));
      return page.items;
    },

    answerApproval(sessionId: string, askId: string, approved: boolean, reason?: string) {
      return timed("approvals.answer", () => client.approvals.answer({ sessionId, askId, approved, ...(reason === undefined ? {} : { reason }) }));
    },

    answerTurn(sessionId: string, turnId: string, askId: string, answer: { readonly approved?: boolean; readonly reason?: string }) {
      return timed("turns.answer", () => client.turns.answer({ sessionId, turnId, askId, ...answer }));
    },

    deleteSession(sessionId: string) {
      return timed("sessions.delete", () => client.sessions.delete({ sessionId }));
    },

    async transcriptPage(sessionId: string, limit: number, cursor?: string): Promise<TranscriptPage> {
      const page = await timed("sessions.transcript", () => client.sessions.transcript({ sessionId, order: "desc", lean: true, limit, ...(cursor === undefined ? {} : { cursor }) }));
      return { turns: page.items.length, nextCursor: page.nextCursor };
    },

    async sessionsPage(limit: number, cursor?: string): Promise<PageOf> {
      const page = await timed("sessions.list", () => client.sessions.list({ limit, ...(cursor === undefined ? {} : { cursor }) }));
      return { items: page.items.length, nextCursor: page.nextCursor ?? null };
    },

    async searchHistory(query: string): Promise<number> {
      const found = await timed("history.search", () => client.history.search({ mode: SearchMode.Keyword, query }));
      return found.hits.length;
    },

    /** Watches the sessions (all of them, or one), resuming after a cursor. */
    watchSessions(after?: string, sessionId?: string): StreamTap {
      return tap("sessions.watch", (signal) => client.sessions.watch({ ...(sessionId === undefined ? {} : { sessionId }), ...(after === undefined ? {} : { after }) }, { signal }));
    },

    /** Follows the feed of a turn, resuming after a seq. */
    followFeed(sessionId: string, turnId: string, after?: string): StreamTap {
      return tap("turns.follow", (signal) => client.turns.follow({ sessionId, turnId, ...(after === undefined ? {} : { after }) }, { signal }));
    },

    async workspacesList(projectId: string): Promise<number> {
      const page = await timed("projects.workspaces.list", () => client.projects.workspaces.list({ projectId }));
      return page.items.length;
    },

    async workspacesStatus(projectId: string): Promise<number> {
      const page = await timed("projects.workspaces.status", () => client.projects.workspaces.status({ projectId }));
      return page.items.length;
    },

    removeWorkspace(projectId: string, name: string) {
      return timed("projects.workspaces.remove", () => client.projects.workspaces.remove({ projectId, name }));
    },

    close(): Promise<void> {
      return client.close();
    },
  };
}

export { isAgentError };
