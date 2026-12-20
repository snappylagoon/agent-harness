import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { DeliveryState, MemberStatus, RunPhase } from "@agent-harness/plugin-council/Ui";
import type { CouncilRun } from "@agent-harness/plugin-council/Ui";
import { UsersIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useClient } from "../../client/ClientProvider";
import { messageOf } from "../../lib/Errors";
import { navigate } from "../../router/Router";
import { SESSIONS_ROUTE } from "../../screens/sessions/paths";
import { BlockBubble } from "../chat/MessageBubble";
import type { AgentBlock } from "../chat/AgentBlocks";
import { Markdown } from "../markdown/Markdown";
import { activeCouncil, memberLabel } from "./Council";
import { useCouncilAvailable, useCouncilRun, useCouncilRuns } from "./useCouncil";

const PHASE_LABEL = {
  [RunPhase.Queued]: "Queued", [RunPhase.Deliberating]: "Members working", [RunPhase.Synthesizing]: "Chair preparing answer",
  [RunPhase.Completed]: "Completed", [RunPhase.Failed]: "Failed", [RunPhase.Canceled]: "Canceled",
};

function RunSummary({ run }: { readonly run: CouncilRun }) {
  const members = "members" in run.state ? run.state.members : [];
  const settled = members.filter((member) => member.status !== MemberStatus.Pending).length;
  const label = run.state.phase === RunPhase.Completed && run.state.delivery !== DeliveryState.Delivered
    ? run.state.delivery === DeliveryState.Failed ? "Answer delivery failed" : "Answer ready"
    : PHASE_LABEL[run.state.phase];
  return <span role="status">{label} · {settled}/{run.preset.count} members settled</span>;
}

function StopCouncil({ run, sessionId }: { readonly run: CouncilRun; readonly sessionId: string }) {
  const client = useClient();
  const stop = useMutation({ mutationFn: async () => {
    const result = await client.commands.run({ sessionId, command: "council:stop", arguments: `run="${run.id.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"` });
    if (result.kind === "action" && !result.ok) throw new Error(result.message);
  } });
  if (!activeCouncil(run.state)) return null;
  return <>
    <Button type="button" size="sm" variant="outline" disabled={stop.isPending} onClick={() => stop.mutate()}>{stop.isPending ? "Stopping…" : "Stop Council"}</Button>
    {stop.isError ? <p role="alert" className="text-destructive">{messageOf(stop.error)}</p> : null}
  </>;
}

function RetryCouncil({ run, sessionId }: { readonly run: CouncilRun; readonly sessionId: string }) {
  const client = useClient();
  const retry = useMutation({ mutationFn: async () => {
    const result = await client.commands.run({ sessionId, command: "council:retry", arguments: `run="${run.id.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"` });
    if (result.kind === "action" && !result.ok) throw new Error(result.message);
  } });
  const label = run.state.phase === RunPhase.Completed && run.state.delivery !== DeliveryState.Delivered ? "Send answer"
    : run.state.phase === RunPhase.Failed && run.state.failure.kind === "chair" ? "Retry chair" : null;
  if (label === null) return null;
  return <div><Button type="button" size="sm" variant="outline" disabled={retry.isPending} onClick={() => retry.mutate()}>{retry.isPending ? "Retrying…" : label}</Button>{retry.isError ? <p role="alert">{messageOf(retry.error)}</p> : null}</div>;
}

function RunBody({ run, sessionId }: { readonly run: CouncilRun; readonly sessionId: string }) {
  const members = "members" in run.state ? run.state.members : [];
  return <div className="space-y-4 text-sm">
    <div className="flex flex-wrap items-center gap-3"><RunSummary run={run} /><StopCouncil run={run} sessionId={sessionId} /><RetryCouncil run={run} sessionId={sessionId} /></div>
    <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
      <dt>Preset</dt><dd>{run.preset.name}</dd>
      <dt>Focus</dt><dd className="break-words">{run.focus || "Conversation at launch"}</dd>
      <dt>Chair</dt><dd>{run.preset.chair}</dd>
      <dt>Minimum replies</dt><dd>{run.preset.minimumReplies}</dd>
      <dt>Deadline</dt><dd>{run.preset.timeoutSeconds} seconds</dd>
    </dl>
    <details><summary className="cursor-pointer">Conversation captured at launch</summary><pre className="whitespace-pre-wrap break-words text-xs">{run.brief.context}</pre></details>
    {run.state.phase === RunPhase.Failed ? <p role="alert">Council failed: {run.state.failure.kind === "quorum" ? "too few successful replies" : run.state.failure.kind === "chair" ? "the chair could not prepare an answer" : "the worker was lost"}. Saved replies are below.</p> : null}
    {run.preset.members.map((member, index) => {
      const state = members[index];
      return <section key={index} className="space-y-2 rounded border p-3">
        <h3 className="font-medium">{memberLabel(member)}</h3>
        <p className="text-xs text-muted-foreground">{state?.status ?? MemberStatus.Pending}</p>
        {state?.status === MemberStatus.Completed ? <>
          <Markdown>{state.reply.text}</Markdown>
          {state.reply.costUsd === undefined ? null : <p className="text-xs">Usage: ${state.reply.costUsd.toFixed(4)}</p>}
          {state.reply.childSessionId === undefined ? null : <button type="button" className="underline" onClick={() => navigate(`${SESSIONS_ROUTE}/${encodeURIComponent(state.reply.childSessionId!)}`)}>Open member session</button>}
        </> : state?.status === MemberStatus.Failed ? <p role="alert">{state.reason}</p> : null}
      </section>;
    })}
    {run.state.phase === RunPhase.Completed ? <section className="space-y-2"><h3 className="font-medium">Council answer</h3><Markdown>{run.state.answer.text}</Markdown>{run.state.answer.costUsd === undefined ? null : <p className="text-xs">Chair usage: ${run.state.answer.costUsd.toFixed(4)}</p>}</section> : null}
  </div>;
}

export function CouncilRunDetails({ sessionId, runId, onClose }: { readonly sessionId: string; readonly runId: string; readonly onClose: () => void }) {
  const available = useCouncilAvailable(sessionId);
  const query = useCouncilRun(sessionId, runId, available);
  return <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
    <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
      <DialogHeader><DialogTitle>Council run</DialogTitle><DialogDescription>{runId}</DialogDescription></DialogHeader>
      {!available ? <p>Council is unavailable.</p> : query.isPending ? <p role="status">Loading Council run…</p> : query.isError ? <p role="alert">{messageOf(query.error)} <button type="button" className="underline" onClick={() => void query.refetch()}>Retry</button></p> : <RunBody run={query.data} sessionId={sessionId} />}
    </DialogContent>
  </Dialog>;
}

export function CouncilProgress({ sessionId }: { readonly sessionId: string }) {
  const available = useCouncilAvailable(sessionId);
  const query = useCouncilRuns(sessionId, available);
  const [detail, setDetail] = useState<string | null>(null);
  if (!available) return null;
  const runs = (query.data ?? []).filter((run) => activeCouncil(run.state));
  const recent = (query.data ?? []).filter(({ state }) => state.phase === RunPhase.Failed || state.phase === RunPhase.Canceled
    || (state.phase === RunPhase.Completed && state.delivery !== DeliveryState.Delivered)).slice(0, 3);
  return <>
    {query.isError ? <p role="alert" className="text-xs">Could not load Council progress. <button type="button" className="underline" onClick={() => void query.refetch()}>Retry</button></p> : null}
    {[...runs, ...recent].map((run) => <section key={run.id} aria-label="Council progress" className="flex flex-wrap items-center gap-2 rounded-lg border p-3 text-xs">
      <UsersIcon className="size-4" aria-hidden /><strong>Council</strong><span className="min-w-0 break-words">{run.focus || run.preset.name}</span>
      <RunSummary run={run} /><Button type="button" variant="ghost" size="sm" onClick={() => setDetail(run.id)}>View run</Button><StopCouncil run={run} sessionId={sessionId} />
    </section>)}
    {detail === null ? null : <CouncilRunDetails key={`${sessionId}:${detail}`} sessionId={sessionId} runId={detail} onClose={() => setDetail(null)} />}
  </>;
}

export function CouncilResult({ block, sessionId, clampKey }: { readonly block: AgentBlock; readonly sessionId: string | undefined; readonly clampKey: string }) {
  const available = useCouncilAvailable(sessionId ?? null);
  const [open, setOpen] = useState(false);
  const run = useCouncilRun(sessionId ?? "", block.job ?? "", available && sessionId !== undefined && block.job !== null);
  return <div className="space-y-1" data-slot="council-result">
    <BlockBubble icon={UsersIcon} label={run.data?.focus ? `Council · ${run.data.focus}` : "Council"} text={block.text} meta={[]} clampKey={clampKey} />
    {!available || sessionId === undefined || block.job === null ? null : <>
      <Button type="button" variant="ghost" size="sm" onClick={() => setOpen(true)}>View run</Button>
      {open ? <CouncilRunDetails sessionId={sessionId} runId={block.job} onClose={() => setOpen(false)} /> : null}
    </>}
  </div>;
}
