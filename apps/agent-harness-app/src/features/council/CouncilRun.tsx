import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { COUNCIL_CONTEXT_LIMIT, COUNCIL_REPLY_COMMAND, CouncilQuestionStatus, CouncilRunMode, DeliveryState, MemberStatus, RunPhase } from "@agent-harness/plugin-council/Ui";
import type { CouncilQuestion, CouncilRun, Reply } from "@agent-harness/plugin-council/Ui";
import { UsersIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { MessageContent } from "@/components/ui/message";
import { Textarea } from "@/components/ui/textarea";
import { Trace, TraceChevron, TraceCollapsible, TraceCollapsibleContent, TraceCollapsibleTrigger, TraceIcon, TraceLine, TraceTitle } from "@/components/ui/trace";
import { useFlag } from "../settings/Flags";
import { OpenSessionsBesideButton } from "../layout/OpenSessionsBesideButton";
import { useDelegatesOfRoot } from "../subagents/useDelegates";
import { useClient } from "../../client/ClientProvider";
import { messageOf } from "../../lib/Errors";
import { navigate } from "../../router/Router";
import { SESSIONS_ROUTE } from "../../screens/sessions/paths";
import { BlockBubble } from "../chat/MessageBubble";
import { MessageRow } from "../chat/MessageReveal";
import { UserMessageBubble } from "../chat/UserMessageBubble";
import { ReplyMetadata } from "../chat/ReplyMetadata";
import { Markdown } from "../markdown/Markdown";
import { formatElapsed, tokenLabel } from "../subagents/Rows";
import { activeCouncil, memberLabel } from "./Council";
import { useCouncilAvailable, useCouncilRun } from "./useCouncil";

const PHASE_LABEL = {
  [RunPhase.Queued]: "Queued", [RunPhase.Deliberating]: "Members working", [RunPhase.Synthesizing]: "Chair preparing answer",
  [RunPhase.Completed]: "Completed", [RunPhase.Failed]: "Failed", [RunPhase.Canceled]: "Canceled",
};

export function CouncilReplyMetadata({ label, reply, fallbackModel }: {
  readonly label: string;
  readonly reply: Reply;
  readonly fallbackModel: string | undefined;
}) {
  const address = reply.model || fallbackModel;
  if (!address && reply.totalTokens === undefined && reply.elapsedMs === undefined && reply.endedAt === undefined) return null;
  return <ReplyMetadata
    slot="council-reply-metadata"
    label={label}
    address={address}
    totalTokens={reply.totalTokens}
    endedAt={reply.endedAt}
    elapsedMs={reply.elapsedMs}
  />;
}

export function CouncilTotals({ run }: { readonly run: CouncilRun }) {
  if (run.state.phase !== RunPhase.Completed) return null;
  const { answer, members } = run.state;
  const counts = [answer.totalTokens, ...members.map((member) =>
    member.status === MemberStatus.Completed ? member.reply.totalTokens : undefined)];
  const reported = counts.filter((count) => count !== undefined);
  const total = reported.reduce((sum, count) => sum + count, 0);
  const took = answer.endedAt === undefined || run.startedAt === undefined ? NaN
    : Date.parse(answer.endedAt) - run.startedAt;
  const tokens = reported.length === 0 ? null
    : `${tokenLabel(total)} ${reported.length === counts.length ? "tokens" : "reported tokens"}`;
  const elapsed = Number.isFinite(took) && took >= 0 ? formatElapsed(took) : null;
  if (tokens === null && elapsed === null) return null;
  return <p className="text-xs text-muted-foreground">{["Council total", tokens, elapsed].filter(Boolean).join(" · ")}</p>;
}

function RunSummary({ run }: { readonly run: CouncilRun }) {
  const members = "members" in run.state ? run.state.members : [];
  const settled = members.filter((member) => member.status !== MemberStatus.Pending).length;
  const label = run.mode !== CouncilRunMode.Conversation && run.state.phase === RunPhase.Completed && run.state.delivery !== DeliveryState.Delivered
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
  const label = run.mode === CouncilRunMode.Conversation ? null
    : run.state.phase === RunPhase.Completed && run.state.delivery !== DeliveryState.Delivered ? "Send answer"
    : run.contextSource === "explicit" && run.state.phase === RunPhase.Failed && run.state.failure.kind === "chair" ? "Retry chair" : null;
  if (label === null) return null;
  return <div><Button type="button" size="sm" variant="outline" disabled={retry.isPending} onClick={() => retry.mutate()}>{retry.isPending ? "Retrying…" : label}</Button>{retry.isError ? <p role="alert">{messageOf(retry.error)}</p> : null}</div>;
}

function RunBody({ run, sessionId }: { readonly run: CouncilRun; readonly sessionId: string }) {
  const members = "members" in run.state ? run.state.members : [];
  const answer = run.state.phase === RunPhase.Completed ? run.state.answer : null;
  const chairSessionId = answer?.childSessionId;
  return <div className="space-y-4 text-sm">
    <div className="flex flex-wrap items-center gap-3"><RunSummary run={run} /><StopCouncil run={run} sessionId={sessionId} /><RetryCouncil run={run} sessionId={sessionId} /></div>
    <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
      {run.chair === undefined ? <><dt>Preset</dt><dd>{run.preset.name}</dd></> : null}
      <dt>Question</dt><dd className="break-words">{run.focus || "Current discussion"}</dd>
      <dt>Chair</dt><dd>{run.chair === undefined ? run.preset.chair : memberLabel(run.chair)}</dd>
      <dt>Minimum replies</dt><dd>{run.preset.minimumReplies}</dd>
      <dt>Deadline</dt><dd>{run.preset.timeoutSeconds} seconds</dd>
    </dl>
    {run.brief.context === "" ? null : <details><summary className="cursor-pointer">Saved context</summary><pre className="whitespace-pre-wrap break-words text-xs">{run.brief.context}</pre></details>}
    {run.state.phase === RunPhase.Failed ? <p role="alert">Council failed: {run.state.failure.kind === "quorum" ? "too few successful replies" : run.state.failure.kind === "chair" ? "the chair could not prepare an answer" : "the worker was lost"}. Saved replies are below.</p> : null}
    {run.preset.members.map((member, index) => {
      const state = members[index];
      return <section key={index} className="space-y-2 rounded border p-3">
        <h3 className="font-medium">{memberLabel(member)}</h3>
        <p className="text-xs text-muted-foreground">{state?.status ?? MemberStatus.Pending}</p>
        {state?.status === MemberStatus.Completed ? <>
          <Markdown>{state.reply.text}</Markdown>
          <CouncilReplyMetadata label={member.role ?? "Member"} reply={state.reply} fallbackModel={member.model} />
          {state.reply.costUsd === undefined ? null : <p className="text-xs">Usage: ${state.reply.costUsd.toFixed(4)}</p>}
          {state.reply.childSessionId === undefined ? null : <button type="button" className="underline" onClick={() => navigate(`${SESSIONS_ROUTE}/${encodeURIComponent(state.reply.childSessionId!)}`)}>Open member session</button>}
        </> : state?.status === MemberStatus.Failed ? <p role="alert">{state.reason}</p> : null}
      </section>;
    })}
    {answer === null ? null : <section className="space-y-2">
      <h3 className="font-medium">Council answer</h3>
      <Markdown>{answer.text}</Markdown>
      <CouncilReplyMetadata label="Chair" reply={answer} fallbackModel={run.chair === undefined ? run.preset.chair : run.chair.model} />
      <CouncilTotals run={run} />
      {answer.costUsd === undefined ? null : <p className="text-xs">Chair usage: ${answer.costUsd.toFixed(4)}</p>}
      {chairSessionId === undefined ? null : <button type="button" className="underline" onClick={() => navigate(`${SESSIONS_ROUTE}/${encodeURIComponent(chairSessionId)}`)}>Open chair session</button>}
    </section>}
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

export function CouncilStart({ run, sessionId }: { readonly run: CouncilRun; readonly sessionId: string }) {
  const [open, setOpen] = useState(false);
  const [details, setDetails] = useState(false);
  const dock = useFlag("dockEnabled");
  const memberSessions = Object.values(run.memberSessions ?? {});
  const delegates = useDelegatesOfRoot(open && memberSessions.length > 0 ? sessionId : null).query.data;
  return <Trace data-tool="council">
    <TraceCollapsible open={open} onOpenChange={setOpen}>
      <TraceCollapsibleTrigger chevron="after-title">
        <TraceLine><TraceIcon><UsersIcon /></TraceIcon><TraceTitle>Starting Council</TraceTitle><TraceChevron /></TraceLine>
      </TraceCollapsibleTrigger>
      <TraceCollapsibleContent className="space-y-2 text-sm">
        {memberSessions.length === 0 ? null : <ul className="space-y-1">
          {run.preset.members.map((member, index) => {
            const childId = run.memberSessions?.[index];
            if (childId === undefined) return null;
            const delegate = delegates?.find(({ id }) => id === childId);
            const state = "members" in run.state ? run.state.members[index] : undefined;
            const name = memberLabel(member);
            return <li key={childId} className="flex items-center gap-2 text-sm">
              <button type="button" className="underline" onClick={() => navigate(`${SESSIONS_ROUTE}/${encodeURIComponent(childId)}`)}>{name}</button>
              <span className="text-muted-foreground">{state !== undefined && state.status !== MemberStatus.Pending ? state.status : delegate?.agentState ?? "working"}</span>
              {dock ? <OpenSessionsBesideButton name={name} sessionIds={[childId]} /> : null}
            </li>;
          })}
        </ul>}
        {run.brief.context === "" ? null : <details><summary>Context</summary><Markdown>{run.brief.context}</Markdown></details>}
        <div className="flex flex-wrap items-center gap-2">
          <RunSummary run={run} />
          <Button type="button" variant="ghost" size="sm" onClick={() => setDetails(true)}>View run</Button>
          <StopCouncil run={run} sessionId={sessionId} />
          <RetryCouncil run={run} sessionId={sessionId} />
        </div>
      </TraceCollapsibleContent>
    </TraceCollapsible>
    {details ? <CouncilRunDetails sessionId={sessionId} runId={run.id} onClose={() => setDetails(false)} /> : null}
  </Trace>;
}

export function CouncilQuestionRow({ run, question, sessionId }: { readonly run: CouncilRun; readonly question: CouncilQuestion; readonly sessionId: string }) {
  const client = useClient();
  const [open, setOpen] = useState(true);
  const [reply, setReply] = useState("");
  const answer = useMutation({ mutationFn: async (text: string) => {
    const result = await client.commands.run({ sessionId, command: COUNCIL_REPLY_COMMAND, arguments: { run: run.id, question: question.id, text } });
    if (result.kind === "action" && !result.ok) throw new Error(result.message);
  } });
  const member = run.preset.members[question.memberIndex];
  const label = `Question from Council${member?.role ? ` · ${member.role}` : ""}`;
  return <div className="space-y-2" data-slot="council-question">
    <Trace>
      <TraceCollapsible open={open} onOpenChange={setOpen}>
        <TraceCollapsibleTrigger chevron="after-title">
          <TraceLine><TraceIcon><UsersIcon /></TraceIcon><TraceTitle>{label}</TraceTitle><TraceChevron /></TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent className="space-y-2">
          <BlockBubble text={question.text} meta={[]} clampKey={question.id} />
          {question.status === CouncilQuestionStatus.Pending && run.state.phase === RunPhase.Deliberating ? <form className="space-y-2" onSubmit={(event) => {
            event.preventDefault();
            if (reply.trim() !== "" && !answer.isPending && !answer.isSuccess) answer.mutate(reply.trim());
          }}>
            <Textarea aria-label="Reply to Council" maxLength={COUNCIL_CONTEXT_LIMIT} rows={2} value={reply} disabled={answer.isPending || answer.isSuccess} onChange={(event) => setReply(event.target.value)} />
            <Button type="submit" size="sm" disabled={reply.trim() === "" || answer.isPending || answer.isSuccess}>Reply to Council</Button>
            {answer.isError ? <p role="alert">{messageOf(answer.error)}</p> : null}
          </form> : null}
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
    {question.status === CouncilQuestionStatus.Answered
      ? <CouncilUserMessage id={question.id} text={question.reply} /> : null}
  </div>;
}

export function CouncilUserMessage({ id, text }: { readonly id: string; readonly text: string }) {
  return <MessageRow align="end"><MessageContent><UserMessageBubble messageKey={`council:${id}:user`} text={text} /></MessageContent></MessageRow>;
}
