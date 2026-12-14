import { useQuery } from "@tanstack/react-query";
import { useReducer, useRef } from "react";
import type { AutomationRun } from "@agent-harness/client-sdk";
import { Button } from "@/components/ui/button";
import { ProblemAlert } from "@/components/ProblemAlert";
import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { messageOf } from "../../lib/Errors";
import { canCancel, canRetry, RUNTIME_UNAVAILABLE_MESSAGE, runLabel, RunsEvent, RunsPhase, runsTransition, runtimeUnavailable, type RunsState } from "./RunsState";

const when = (epoch: number): string => new Date(epoch).toISOString();

/** Read-and-control view of this session's durable runs; it never starts or replays execution. */
export function Runs({ sessionId }: { sessionId: string }) {
  const client = useClient();
  const [state, send] = useReducer(runsTransition, { phase: RunsPhase.List } as RunsState);
  const serial = useRef(0);
  const runs = useQuery({ queryKey: keys.automation.runs(sessionId), queryFn: ({ signal }) => client.automation.runs.list({ sessionId, limit: 50 }, { signal }), retry: false });
  const selectedId = state.phase === RunsPhase.List ? null : state.runId;
  const detail = useQuery({ queryKey: keys.automation.run(selectedId ?? ""), enabled: selectedId !== null, queryFn: ({ signal }) => client.automation.runs.get({ runId: selectedId! }, { signal }), retry: false });
  const artifacts = useQuery({ queryKey: keys.automation.artifacts(selectedId ?? ""), enabled: selectedId !== null, queryFn: ({ signal }) => client.automation.artifacts.list({ runId: selectedId! }, { signal }), retry: false });
  const rows = runs.data?.items ?? [];
  const run: AutomationRun | undefined = detail.data;
  const cancel = async (target: AutomationRun): Promise<void> => {
    const request = ++serial.current;
    send({ type: RunsEvent.Cancel, request });
    try {
      await client.automation.runs.cancel({ runId: target.id, expectedRevision: target.revision });
      send({ type: RunsEvent.Cancelled, request });
      void runs.refetch();
      void detail.refetch();
    } catch (error) { send({ type: RunsEvent.Failed, request, message: messageOf(error) }); }
  };
  return (
    <div className="automation-layout">
      <aside className="automation-catalogue" aria-label="Session runs">
        <div className="automation-script-list">
          {runs.isPending ? <p role="status">Loading runs…</p> : null}
          {runs.isError ? <ProblemAlert message={messageOf(runs.error)} /> : null}
          {runs.isSuccess && rows.length === 0 ? <p>No runs yet.</p> : null}
          {rows.map((row) => <button key={row.id} type="button" className="automation-run-row" aria-pressed={selectedId === row.id} disabled={state.phase === RunsPhase.Cancelling} onClick={() => send({ type: RunsEvent.Select, runId: row.id })}><span>{row.scriptId}</span><small>rev {row.sourceRevision}</small><small>{runLabel(row)}</small><small>{when(row.deadlineAt)}</small></button>)}
        </div>
      </aside>
      <section className="automation-runs" aria-label="Run detail">
        {selectedId === null ? <p>Select a run.</p> : null}
        {"problem" in state && state.problem ? <ProblemAlert message={state.problem} /> : null}
        {detail.isError ? <ProblemAlert message={messageOf(detail.error)} /> : null}
        {run ? <>
          <div className="automation-chrome"><span>{runLabel(run)} · Script {run.scriptId} revision {run.sourceRevision}</span>{canCancel(run) ? <Button variant="outline" disabled={state.phase === RunsPhase.Cancelling} onClick={() => void cancel(run)}>Cancel run</Button> : null}</div>
          {runtimeUnavailable(run) ? <p role="status">{RUNTIME_UNAVAILABLE_MESSAGE}</p> : null}
          {canRetry(run) ? <p>Retrying needs a fresh approval.</p> : null}
          <h3>Assertions</h3>
          {run.report === null || run.report.assertions.length === 0 ? <p>No assertions recorded.</p> : <ul aria-label="Assertions">{run.report.assertions.map((item, index) => <li key={index}>{item.title} · {item.outcome === "passed" ? "Passed" : "Failed"} · {item.durationMs} ms</li>)}</ul>}
          <h3>Artifacts</h3>
          {artifacts.isError ? <ProblemAlert message={messageOf(artifacts.error)} /> : null}
          {artifacts.isSuccess && artifacts.data.items.length === 0 ? <p>No artifacts.</p> : null}
          <ul aria-label="Artifacts">{(artifacts.data?.items ?? []).map((item) => <li key={item.id}>{item.name} · {item.kind} · {item.bytes.toLocaleString()} bytes</li>)}</ul>
        </> : null}
      </section>
    </div>
  );
}
