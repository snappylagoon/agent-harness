import { withSessionCleanupBudget } from "./SessionDeletionCleanup";
import type { CleanupOptions, CleanupStop } from "./SessionDeletionCleanup";
export { runPostCommitSessionCleanup, postCommitSessionCleanupStatus } from "./SessionDeletionCleanup";
export type { SessionDeletionEffect, PostCommitCleanupReport } from "./SessionDeletionCleanup";
import { pendingSessionTraceCleanup, recordSessionTraceCleanup, SessionTraceCleanupPhase, purgeTrace, sessionPrefix } from "@agent-harness/sessions/services";
import type { SessionEnv, TraceCleanupOutcome } from "@agent-harness/sessions/services";

export type SessionTraceCleanupHost = { withEnv<T>(work: (env: SessionEnv) => Promise<T>): Promise<T> };

export type TraceCleanupReport = { examined: number; purged: number; deferred: number; ackFailed: number; stopped: CleanupStop };

/** Explicit maintenance only. Automatic host deletion/start/recovery draining is disabled. */
export async function collectSessionTraces(host: SessionTraceCleanupHost, sessionIds?: readonly string[], options: CleanupOptions = {}): Promise<TraceCleanupReport> {
  const report: TraceCleanupReport = { examined: 0, purged: 0, deferred: 0, ackFailed: 0, stopped: null };
  if (sessionIds?.length === 0) return report;
  report.stopped = await withSessionCleanupBudget(host, options, async (step, signal) => {
    const tickets = await step(() => host.withEnv(env => pendingSessionTraceCleanup(env, 4, sessionIds)));
    for (const ticket of tickets.slice(0, 4)) {
      signal.throwIfAborted();
      report.examined += 1;
      let outcome: TraceCleanupOutcome;
      if (ticket.data["ownership"] !== "trace_creation") {
        outcome = { phase: SessionTraceCleanupPhase.Retained, error: "legacy trace creation ownership is unavailable" };
        report.deferred += 1;
      } else {
        try {
          const trace = await step(() => host.withEnv(async env => {
            if (await env.uow.sessions.get(ticket.id) !== null) throw new Error("session still exists; trace retained");
            if (ticket.data["prefix"] !== sessionPrefix(ticket.id)) throw new Error("invalid trace cleanup ticket");
            if (env.trace === null || typeof ticket.data["storeScope"] !== "string" || ticket.data["storeScope"] !== env.trace.store.cleanupScope) throw new Error("original trace store is unavailable; trace retained");
            return env.trace;
          }));
          await step(() => purgeTrace(trace, sessionPrefix(ticket.id), signal));
          outcome = { phase: SessionTraceCleanupPhase.Purged };
          report.purged += 1;
        } catch (error) {
          signal.throwIfAborted();
          outcome = { phase: SessionTraceCleanupPhase.Pending, error: error instanceof Error ? error.message : String(error) };
          report.deferred += 1;
        }
      }
      try { await step(() => host.withEnv(env => recordSessionTraceCleanup(env, ticket, outcome))); }
      catch (error) {
        signal.throwIfAborted();
        report.ackFailed += 1;
        console.warn(`trace cleanup acknowledgement retained for ${ticket.id}`, error);
      }
    }
  });
  return report;
}
