import { assertNever, isBackgroundJobHandle } from "@agent-harness/client-sdk";
import { TurnTrigger } from "../../../../../packages/core/src/TurnTrigger";
import { AGENT_SESSION, AGENT_STOP, SEND_MESSAGE } from "../../../../../packages/core/src/AgentTalk";
import { Fragment, useCallback, useState } from "react";
import type { ReactNode } from "react";

import { Badge } from "@/components/ui/badge";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { ClampedContent } from "@/components/ui/clamped-content";
import { CodeBlock, CodeBlockHeader, CodeBlockTitle } from "@/components/ui/code-block";
import { Message, MessageContent, MessageFooter } from "@/components/ui/message";
import { MessageRow } from "./MessageReveal";
import { AgentBlockKind, parseAgentBlock } from "./AgentBlocks";
import { CouncilResult } from "../council/CouncilResult";
import { COUNCIL_SESSION_TYPE, MemberKind, RunPhase, type CouncilRun } from "@agent-harness/plugin-council/Ui";
import type { AgentBlock } from "./AgentBlocks";
import { BlockBubble } from "./MessageBubble";
import { UserMessageBubble } from "./UserMessageBubble";
import { agentIconOf } from "../layout/TabIcons";
import { questionLabel } from "../subagents/Rows";
import { LightbulbIcon } from "lucide-react";
import { TOOL_ICONS } from "../kinds/KindIcons";
import { toolIconKindOf } from "./ToolIcons";
import { Trace, TraceChevron, TraceCollapsible, TraceIcon, TraceCollapsibleContent, TraceCollapsibleTrigger, TraceLine, TraceTitle } from "@/components/ui/trace";
import { SkillRows } from "./SkillLoadedRow";
import { CompactionRow } from "./Separators";
import type { ToolView } from "../../feed/Reducer";
import type { TurnView } from "../../feed/TurnView";
import { show } from "../../lib/Json";
import { Markdown } from "../markdown/Markdown";
import type { FileLinkTarget } from "../markdown/FileLink";
import { openTranscriptFile } from "../files/OpenFile";
import { bashTitle, bashView, reasoningLine, toolLine, toolPresentationOutcome } from "./Adapter";
import type { BashView } from "./Adapter";
import { stepsHint } from "../settings/TypeSettings";
import { Slot, SlotEntry, useSlot } from "../../slots/Slot";
import { UiSlot } from "../../slots/Slots";
import { agentLabel, agentResultLabel, agentToolLabel, assignmentGroupsOf, GroupKind, isAgentLaunchTool, launchEntries, reportLabel, requestInputOf } from "../subagents/Rows";
import { markOf, taskOf } from "../subagents/States";
import { useSubagentsOfRoot } from "../subagents/useSubagents";
import { taskLine } from "../sidebar/Agents";
import { AgentAvatar } from "./AgentAvatar";
import { entriesOfAssignments, entriesOfResults, Phases, SubAgentGroup } from "./SubAgentRows";
import { QUESTION_TOOL } from "./ComposerContextMenuAsk";
import { openedTerminal } from "../terminal/OpenedTerminal";
import { TerminalCard } from "../terminal/TerminalCard";
import { workOf } from "../../feed/TurnWork";
import { WorkLayout } from "./WorkDrawer";
import { ToolApprovalIcon, TurnPartToolApproval, TurnPartToolQuestion } from "./TurnPartToolAsks";
import { MessageAttachmentCard } from "../attachments/MessageAttachmentCard";
import type { MessageAttachment } from "../attachments/MessageAttachments";


function ToolText({ messageKey, text }: { readonly messageKey: string; readonly text: string }): ReactNode {
  return <ClampedContent as="pre" messageKey={messageKey} text={text} toggleSide="start" expandedScroll bleed="0.625rem" className="px-2.5 pt-1.5 pb-2.5" bodyClassName="font-mono leading-relaxed whitespace-pre-wrap break-words" />;
}

function BashBlocks({ view, failed, callKey }: { readonly view: BashView; readonly failed: boolean; readonly callKey: string }): ReactNode {
  const ending = view.timedOut
    ? "timed out"
    : view.aborted
      ? "aborted"
      : view.backgrounded
        ? "running in background"
        : view.exit === null
          ? "no exit code"
          : `exit ${view.exit}`;
  return (
    <>
      <CodeBlock size="sm">
        <CodeBlockHeader>
          <CodeBlockTitle>{view.workdir === null ? "Command" : `Command in ${view.workdir}`}</CodeBlockTitle>
        </CodeBlockHeader>
        <ToolText messageKey={`${callKey}:input`} text={`$ ${view.command}`} />
      </CodeBlock>
      {view.output === "" && view.exit === null && !view.timedOut && !view.aborted ? null : (
        <CodeBlock size="sm" variant={failed ? "destructive" : "default"}>
          <CodeBlockHeader>
            <CodeBlockTitle>{`Output (${ending})`}</CodeBlockTitle>
          </CodeBlockHeader>
          <ToolText messageKey={`${callKey}:output`} text={view.output} />
        </CodeBlock>
      )}
    </>
  );
}

function MessageAttachments({ attachments, align }: { readonly attachments: readonly MessageAttachment[]; readonly align: "start" | "end" }): ReactNode {
  if (attachments.length === 0) return null;
  return (
    <div
      role="group"
      aria-label="Attachments"
      data-slot="message-attachments"
      data-align={align}
      className={`flex max-w-full flex-wrap items-end gap-2 ${align === "end" ? "justify-end" : "justify-start"}`}
    >
      {attachments.map((attachment, at) => <MessageAttachmentCard key={`${attachment.fileId}:${at}`} attachment={attachment} presentation="row" />)}
    </div>
  );
}

function LaunchBrief({ tool, turnId }: { readonly tool: ToolView; readonly turnId: string }): ReactNode {
  const text = launchEntries(tool.input).flatMap(({ issue, task }) => [
    typeof issue === "number" && Number.isInteger(issue) && issue > 0 ? `**Issue #${issue}**` : "",
    typeof task === "string" ? task.trim() : "",
  ]).filter(Boolean).join("\n\n");
  return text === "" ? null : <BlockBubble text={text} meta={[]} clampKey={`${turnId}:${tool.callId}:brief`} />;
}

function LaunchDetails({ tool, turnId, failed }: { readonly tool: ToolView; readonly turnId: string; readonly failed: boolean }): ReactNode {
  return (
    <>
      <LaunchBrief tool={tool} turnId={turnId} />
      {tool.status === "awaiting_approval" || tool.status === "denied" ? <TurnPartToolApproval tool={tool} /> : null}
      {failed && tool.output ? (
        <CodeBlock size="sm">
          <CodeBlockHeader><CodeBlockTitle>Error</CodeBlockTitle></CodeBlockHeader>
          <ToolText messageKey={`${turnId}:${tool.callId}:output`} text={tool.output} />
        </CodeBlock>
      ) : null}
      {failed && tool.status !== "denied" && tool.reason !== null ? <p className="text-xs text-muted-foreground">{tool.reason}</p> : null}
    </>
  );
}

function ToolTraceDetails({ tool, sessionId, turnId, shell, failed, agentCall }: {
  tool: ToolView; sessionId: string; turnId: string; shell: BashView | null; failed: boolean; agentCall: boolean;
}): ReactNode {
  const context = { sessionId, turnId, toolName: tool.name, input: tool.input, output: tool.output, tool: tool.name };
  const renderers = useSlot(UiSlot.TurnPartTool, context, tool.name);
  const isQuestion = tool.name === QUESTION_TOOL;
  return (
    <>
      {isQuestion ? <TurnPartToolQuestion tool={tool} /> : <TurnPartToolApproval tool={tool} />}
      {renderers[0] !== undefined ? (
        <SlotEntry entry={renderers[0]} ctx={context} position={{ index: 0, count: 1 }} />
      ) : isQuestion ? null : shell !== null ? (
        <BashBlocks view={shell} failed={failed} callKey={`${turnId}:${tool.callId}`} />
      ) : (
        <>
          <CodeBlock size="sm">
            <ToolText messageKey={`${turnId}:${tool.callId}:input`} text={show(tool.input)} />
          </CodeBlock>
          {tool.output === null ? null : (
            <CodeBlock size="sm" variant={failed && !agentCall ? "destructive" : "default"}>
              {failed ? <CodeBlockHeader><CodeBlockTitle>Error</CodeBlockTitle></CodeBlockHeader> : null}
              <ToolText messageKey={`${turnId}:${tool.callId}:output`} text={tool.output} />
            </CodeBlock>
          )}
        </>
      )}
      {tool.reason === null ? null : <p className="text-xs text-muted-foreground">Reason: {tool.reason}</p>}
    </>
  );
}

export function ToolTrace({ tool, sessionId = "", turnId = "", disclosure, recipientLabel }: {
  tool: ToolView; sessionId?: string; turnId?: string; disclosure?: { open: boolean; setOpen: (open: boolean) => void }; recipientLabel?: string;
}) {
  const shell = bashView(tool);
  const outcome = toolPresentationOutcome(tool, shell);
  const failed = outcome.status === "failed" || outcome.status === "denied";
  const [local, setLocal] = useState<{ readonly callId: string; readonly open: boolean } | null>(null);
  const open = disclosure?.open ?? (local?.callId === tool.callId && local.open);
  const setOpen = disclosure?.setOpen ?? ((open: boolean) => setLocal({ callId: tool.callId, open }));
  const line = toolLine(tool, outcome);
  const iconKind = toolIconKindOf(tool.name, shell, outcome, tool.input);
  const input = requestInputOf(tool.name, tool.input);
  const Icon = TOOL_ICONS[iconKind];
  const base = shell === null || shell.command === "" ? line.title : line.title.replace(tool.name, () => `$ ${bashTitle(shell.command)}`);
  const action = agentToolLabel(tool, recipientLabel);
  const starting = action === null && input !== "" && STARTING_TITLE.test(base);
  const title = action ?? (starting ? input : base);
  const agentCall = action !== null;
  const opened = openedTerminal(tool.name, tool.output);
  return (
    <Trace data-tool={tool.name} data-status={tool.status} data-outcome={outcome.status}>
      <TraceCollapsible open={open} onOpenChange={setOpen}>
        <TraceCollapsibleTrigger chevron={agentCall ? "after-title" : undefined} aria-label={starting ? base : undefined} aria-description={action === null ? undefined : outcome.status.replaceAll("_", " ")}>
          <TraceLine status={agentCall && failed ? undefined : line.status} title={starting ? base : undefined}>
            <TraceIcon data-tool-icon={iconKind}><Icon /></TraceIcon>
            <TraceTitle>{title}</TraceTitle>
            <ToolApprovalIcon tool={tool} />
            {agentCall ? <TraceChevron /> : null}
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent className="flex flex-col gap-2">
          {isAgentLaunchTool(tool.name, tool.input)
            ? <LaunchDetails tool={tool} turnId={turnId} failed={failed} />
            : <ToolTraceDetails tool={tool} sessionId={sessionId} turnId={turnId} shell={shell} failed={failed} agentCall={agentCall} />}
        </TraceCollapsibleContent>
      </TraceCollapsible>
      {opened === null ? null : <TerminalCard terminal={opened} />}
    </Trace>
  );
}

function ForegroundAgentReply({ tool }: { readonly tool: ToolView }): ReactNode {
  if (!isAgentLaunchTool(tool.name, tool.input) || Array.isArray(tool.input.agents) || tool.status !== "succeeded" || tool.isError || !tool.output || isBackgroundJobHandle(tool.output)) {
    return null;
  }
  const text = tool.output.replace(/ \(subagent session [^\s)]+\)$/, "");
  return <BlockBubble label={reportLabel(tool.name)} text={text} meta={[]} />;
}

function blockMeta(block: AgentBlock): string[] {
  return [block.ending, block.job === null ? null : `job ${block.job}`, block.session === null ? null : `session ${block.session}`].filter((part): part is string => part !== null);
}

const STARTING_TITLE = /^(Queued|Waiting for approval|Running) /;

const PLAIN_LABEL: Readonly<Record<AgentBlockKind, string>> = { [AgentBlockKind.Question]: "Question from a subagent", [AgentBlockKind.Result]: "Assignment result", [AgentBlockKind.Council]: "Council" };

function PlainBlockBubble({ block, clampKey }: { readonly block: AgentBlock; readonly clampKey: string }): ReactNode {
  return <BlockBubble icon={agentIconOf(null)} label={PLAIN_LABEL[block.kind]} text={block.text} meta={blockMeta(block)} clampKey={clampKey} />;
}

function NamedBlockBubble({ block, sessionId, session, clampKey }: { readonly block: AgentBlock; readonly sessionId: string; readonly session: string; readonly clampKey: string }): ReactNode {
  const subagents = useSubagentsOfRoot(sessionId).query.data ?? [];
  const item = subagents.find((one) => one.id === session);
  if (item === undefined) {
    return <PlainBlockBubble block={block} clampKey={clampKey} />;
  }
  const mark = block.kind === AgentBlockKind.Question ? undefined : markOf({ state: item.agentState, cause: item.agentStateCause });
  const task = item.title !== null && item.title !== "" ? taskOf(item) : taskLine(item.task);
  const label = block.kind === AgentBlockKind.Question ? questionLabel(item.agentRef) : [agentResultLabel(item.agentRef), task].filter((part) => part !== "").join(" · ");
  return <BlockBubble icon={agentIconOf(item.agentRef)} lead={<AgentAvatar agentRef={item.agentRef} mark={mark} />} label={label} text={block.text} meta={blockMeta(block)} clampKey={clampKey} />;
}

function QuestionRow({ block, sessionId, clampKey }: { readonly block: AgentBlock; readonly sessionId: string | undefined; readonly clampKey: string }): ReactNode {
  const [open, setOpen] = useState(true);
  const subagents = useSubagentsOfRoot(sessionId === undefined || sessionId === "" ? null : sessionId).query.data ?? [];
  const item = block.session === null ? undefined : subagents.find((one) => one.id === block.session);
  const agentRef = item?.agentRef ?? null;
  return (
    <BlockBubble
      dataAttributes={{ "data-kind": block.kind, "data-phase": Phases.Question }}
      icon={agentIconOf(agentRef)}
      lead={agentRef === null ? undefined : <AgentAvatar agentRef={agentRef} />}
      label={questionLabel(agentRef ?? "")}
      text={block.text}
      meta={blockMeta(block)}
      clampKey={clampKey}
      open={open}
      onToggle={() => setOpen((now) => !now)}
    />
  );
}

function AgentBlockBubble({ block, sessionId, clampKey }: { readonly block: AgentBlock; readonly sessionId: string | undefined; readonly clampKey: string }): ReactNode {
  if (block.kind === AgentBlockKind.Council) return <CouncilResult block={block} sessionId={sessionId} clampKey={clampKey} />;
  return sessionId === undefined || sessionId === "" || block.session === null ? <PlainBlockBubble block={block} clampKey={clampKey} /> : <NamedBlockBubble block={block} sessionId={sessionId} session={block.session} clampKey={clampKey} />;
}

export type TurnMessagesProps = {
  readonly view: TurnView;
  readonly userContent?: ReactNode;
  readonly children?: ReactNode;
  readonly beforeAnswer?: ReactNode;
  readonly footer?: ReactNode;
  readonly userFooter?: ReactNode;
  readonly sessionType?: string | null;
  readonly sessionId?: string;
  readonly harnessName?: string | null;
  readonly councilRun?: CouncilRun | null | undefined;
};

export function TurnMessages({ view, userContent, children, beforeAnswer, footer, userFooter, sessionType, sessionId, harnessName = null, councilRun }: TurnMessagesProps) {
  const openFile = useCallback((target: FileLinkTarget) => {
    if (sessionId !== undefined) openTranscriptFile(sessionId, view.turnId, target);
  }, [sessionId, view.turnId]);
  const phase = councilRun?.phase;
  const chairStarted = phase === RunPhase.HandedOver;
  const waitingForMembers = councilRun === null || phase === RunPhase.FanningOut || phase === RunPhase.Waiting;
  // The chair answer is the turn's own final text; an old run may still carry the answer it stored.
  const lastText = chairStarted ? view.parts.findLastIndex((part) => part.kind === "text") : -1;
  const hint = stepsHint(view.state, view.error, sessionType);
  const assignmentGroups = assignmentGroupsOf(view);
  const launches = [...assignmentGroups.values()].flat();
  const hasTargetedTool = Object.values(view.tools).some((tool) =>
    tool.name === AGENT_STOP || tool.name === SEND_MESSAGE || (tool.name === AGENT_SESSION && typeof tool.input.target === "string"));
  const recipients = useSubagentsOfRoot(hasTargetedTool && sessionId ? sessionId : null).query.data;
  const recipientOf = (tool: ToolView): string | undefined => {
    if (tool.name !== AGENT_STOP && tool.name !== SEND_MESSAGE && tool.name !== AGENT_SESSION) return undefined;
    const target = tool.name === AGENT_SESSION ? tool.input.target : tool.input.to;
    if (typeof target !== "string") return undefined;
    const resolvedSession = tool.name === SEND_MESSAGE
      ? /^Sent to (\S+?)(?:[.;]| \(job )/.exec(tool.output ?? "")?.[1]
      : tool.name === AGENT_STOP
        ? /^Stopped \S+ \(([^,)\s]+)/.exec(tool.output ?? "")?.[1]
        : /^<agent_session session="([^"]+)"/.exec(tool.output ?? "")?.[1];
    const councilMember = (councilRun?.members ?? []).find((one) => one.sessionId !== undefined && (one.sessionId === target || one.sessionId === resolvedSession));
    if (councilMember !== undefined) {
      const index = councilMember.index;
      const member = councilRun?.preset.members[index];
      if (member !== undefined) return agentLabel(member.role ?? (member.kind === MemberKind.Agent ? member.agentId : `Member ${index + 1}`));
    }
    const assignment = launches.find((one) => one.sessionId === target || one.jobId === target || one.sessionId === resolvedSession);
    const recipient = recipients?.find((one) => one.id === target || one.id === resolvedSession || one.id === assignment?.sessionId);
    if (tool.name === SEND_MESSAGE) {
      const name = recipient?.labels?.subagent_name ?? assignment?.name;
      if (name) return name;
    }
    const ref = recipient?.agentRef ?? assignment?.agentRef;
    return ref ? agentLabel(ref) : undefined;
  };
  const [openedCalls, setOpenedCalls] = useState<Readonly<Record<string, boolean>>>({});
  const setCallOpen = (callId: string, open: boolean) => setOpenedCalls((current) => ({ ...current, [callId]: open }));
  const [launchGroupChoices, setLaunchGroupChoices] = useState<readonly { open: boolean; members: ReadonlySet<string> }[]>([]);
  const setLaunchGroupOpen = (members: ReadonlySet<string>, open: boolean) =>
    setLaunchGroupChoices((choices) => [
      { open, members },
      ...choices.filter((choice) => ![...choice.members].every((callId) => members.has(callId))),
    ]);
  const launchDetails = (key: string): ReactNode => {
    const [callId = key, index = "0"] = key.split("#");
    const tool = view.tools[callId];
    if (tool === undefined) return null;
    const input = launchEntries(tool.input)[Number(index)] ?? tool.input;
    return <LaunchDetails tool={{ ...tool, callId: key, input }} turnId={view.turnId} failed={false} />;
  };
  const turn = { sessionId: sessionId ?? "", turnId: view.turnId, turnState: view.state, sessionType: sessionType ?? null, route: "chat" };
  const userRow = (message: (typeof view.userMessages)[number], index: number): ReactNode => {
    if (message.text === "" && message.attachments.length === 0 && (index !== 0 || userContent === undefined)) return null;
    const agent = index === 0 && userContent !== undefined ? { block: null, rest: message.text } : parseAgentBlock(message.text);
    const deliveredCouncil = agent.block?.kind === AgentBlockKind.Council && view.trigger === TurnTrigger.JobResult;
    const text = agent.block === null ? message.text : deliveredCouncil ? "" : agent.rest;
    return (
      <Fragment key={message.messageId ?? `u${index}`}>
        {agent.block === null ? null : asked && agent.block.kind === AgentBlockKind.Question ? (
          <MessageRow align="start">
            <MessageContent>
              <QuestionRow block={agent.block} sessionId={sessionId} clampKey={`${view.turnId}:${message.messageId ?? index}:block`} />
            </MessageContent>
          </MessageRow>
        ) : (
          <MessageRow align="start">
            <MessageContent>
              <AgentBlockBubble block={agent.block} sessionId={sessionId} clampKey={`${view.turnId}:${message.messageId ?? index}:block`} />
            </MessageContent>
          </MessageRow>
        )}
        {agent.block !== null && text === "" && message.attachments.length === 0 ? null : (
          <MessageRow align="end">
            <MessageContent>
              <Slot slot={UiSlot.TurnUserMessageBefore} ctx={turn} />
              <MessageAttachments attachments={message.attachments} align="end" />
              {(message.prompts ?? []).length === 0 && (message.skills ?? []).length === 0 ? null : (
                <div role="group" aria-label="Skills" className="flex max-w-full flex-wrap justify-end gap-1">
                  {(message.prompts ?? []).map((name, at) => <Badge key={`prompt:${name}:${at}`} variant="secondary">!{name}</Badge>)}
                  {(message.skills ?? []).map((name, at) => <Badge key={`skill:${name}:${at}`} variant="secondary">${name}</Badge>)}
                </div>
              )}
              {(index === 0 ? userContent : undefined) ?? (text === "" ? null : (
                <UserMessageBubble
                  messageKey={`${view.turnId}:${message.messageId ?? index}:user`}
                  text={text}
                  references={message.references}
                  attachments={message.attachments}
                />
              ))}
              <Slot slot={UiSlot.TurnUserMessageAfter} ctx={turn} />
              {index !== 0 || userFooter === undefined ? null : <MessageFooter className="justify-end gap-1 px-0">{userFooter}</MessageFooter>}
            </MessageContent>
          </MessageRow>
        )}
      </Fragment>
    );
  };
  const reported = new Set(view.parts.flatMap((part) => (part.kind === "report" ? part.results.map((one) => one.job_id) : [])));
  const opening = view.assignmentResults.filter((one) => !reported.has(one.job_id));
  const asked = view.trigger === null && view.assignmentResults.length === 0;
  const thought = (text: string, live: boolean, key: string): ReactNode => {
    const line = reasoningLine(live);
    return (
      <Fragment key={key}>
        <Trace>
          <TraceCollapsible>
            <TraceCollapsibleTrigger>
              <TraceLine status={line.status}>
                <TraceIcon><LightbulbIcon /></TraceIcon>
                <TraceTitle>{line.title}</TraceTitle>
              </TraceLine>
            </TraceCollapsibleTrigger>
            <TraceCollapsibleContent className="text-sm text-muted-foreground"><Markdown streaming={live}>{text}</Markdown></TraceCollapsibleContent>
          </TraceCollapsible>
        </Trace>
        <Slot slot={UiSlot.TurnPartReasoning} ctx={turn} />
      </Fragment>
    );
  };
  return (
    <>
      {opening.length === 0 ? null : (
        <Message>
          <MessageContent className="gap-2">
            <SubAgentGroup kind={GroupKind.Reported} entries={entriesOfResults(opening, launches)} sessionId={sessionId ?? ""} />
          </MessageContent>
        </Message>
      )}
      {view.userMessages.slice(0, 1).map((message, index) => userRow(message, index))}
      {beforeAnswer}
      <MessageRow className="flex-col">
        <MessageContent className="gap-2">
          <Slot slot={UiSlot.TurnAssistantMessageBefore} ctx={turn} />
          <MessageAttachments attachments={view.attachments} align="start" />
          {waitingForMembers ? null : <WorkLayout
            view={view}
            sessionId={sessionId}
            work={workOf(view)}
            harnessName={harnessName}
            label={chairStarted ? "Starting Chair Synthesis" : undefined}
            recipientOf={recipientOf}
            tail={view.reasoning === "" ? null : thought(view.reasoning, view.live, "thinking")}
            nodes={view.parts.map((part, index) => {
            const row = view.paged === true ? index - view.parts.length : index;
            switch (part.kind) {
              case "text": {
                if (index === lastText && councilRun != null) {
                  return <CouncilResult key={councilRun.id} block={{ kind: AgentBlockKind.Council, session: null, job: councilRun.id, ending: null, text: councilRun.answer?.text ?? part.text }} sessionId={sessionId} clampKey={`${view.turnId}:council`} />;
                }
                if (sessionType === COUNCIL_SESSION_TYPE) {
                  const { block, rest } = parseAgentBlock(part.text);
                  if (block?.kind === AgentBlockKind.Council) return (
                    <Fragment key={`p${row}`}>
                      <CouncilResult block={block} sessionId={sessionId} clampKey={`${view.turnId}:council:${row}`} />
                      {rest === "" ? null : <Markdown openFile={sessionId === undefined ? undefined : openFile}>{rest}</Markdown>}
                    </Fragment>
                  );
                }
                return <Markdown key={`p${row}`} openFile={sessionId === undefined ? undefined : openFile}>{part.text}</Markdown>;
              }
              case "reasoning":
                return thought(part.text, false, `p${row}`);
              case "user":
                return (
                  <div key={`p${row}`} data-event="user" data-status={part.status} className="flex w-full flex-col items-end gap-2">
                    {userRow(part.message, 1)}
                  </div>
                );
              case "compaction":
                return <CompactionRow key={`p${row}`} part={part} />;
              case "skill":
                return <SkillRows key={`p${row}`} part={part} />;
              case "report":
                return (
                  <div key={`p${row}`} data-event="report" data-status={part.status} className="contents">
                    <SubAgentGroup kind={GroupKind.Reported} entries={entriesOfResults(part.results, launches)} sessionId={sessionId ?? ""} />
                  </div>
                );
              case "tool": {
                const group = assignmentGroups.get(index);
                if (group !== undefined) {
                  if (group.length === 0) return null;
                  const members = new Set(group.map(({ callId }) => callId));
                  const groupOpen = launchGroupChoices.find((choice) => group.some(({ callId }) => choice.members.has(callId)))?.open;
                  return (
                    <SubAgentGroup
                      key={part.callId} kind={GroupKind.KickedOff} entries={entriesOfAssignments(group)} sessionId={sessionId ?? ""}
                      launch={{ opened: openedCalls, setOpen: setCallOpen, details: launchDetails, groupOpen, setGroupOpen: (open) => setLaunchGroupOpen(members, open) }}
                    />
                  );
                }
                const tool = view.tools[part.callId];
                return tool === undefined ? null : (
                  <Fragment key={part.callId}>
                    <ToolTrace tool={tool} recipientLabel={recipientOf(tool)} sessionId={sessionId ?? ""} turnId={view.turnId} disclosure={
                      agentToolLabel(tool) === null ? undefined : { open: openedCalls[part.callId] ?? false, setOpen: (open) => setCallOpen(part.callId, open) }
                    } />
                    <ForegroundAgentReply tool={tool} />
                  </Fragment>
                );
              }
              default:
                return assertNever(part, "turn part");
            }
          })}
          />}
          {view.streaming === "" ? null : <Markdown streaming openFile={sessionId === undefined ? undefined : openFile}>{view.streaming}</Markdown>}
          {view.retrying === null ? null : <p className="text-sm text-muted-foreground">Retrying: {view.retrying}</p>}
          {children}
          {view.error === null ? null : (
            <Alert variant="destructive">
              <AlertDescription>{view.error}{hint === null ? null : <> {hint}</>}</AlertDescription>
            </Alert>
          )}
          <Slot slot={UiSlot.TurnAssistantMessageAfter} ctx={turn} />
        </MessageContent>
        {footer === undefined ? null : <MessageFooter className="flex-wrap justify-start gap-2 px-0">{footer}</MessageFooter>}
      </MessageRow>
    </>
  );
}
