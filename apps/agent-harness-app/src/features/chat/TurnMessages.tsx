import { assertNever } from "@agent-harness/client-sdk";
import { Fragment, useState } from "react";
import type { ReactNode } from "react";

import { Badge } from "@/components/ui/badge";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { ClampedContent } from "@/components/ui/clamped-content";
import { CodeBlock, CodeBlockHeader, CodeBlockTitle } from "@/components/ui/code-block";
import { Message, MessageContent, MessageFooter } from "@/components/ui/message";
import { CatalogueStatus } from "../editor/ReferenceTokens";
import { SegmentType, splitMessageText } from "./MessageChips";
import { ReferenceChip } from "./ReferenceChip";
import { useKnownReferences } from "./useKnownReferences";
import { MessageRow } from "./MessageReveal";
import { AgentBlockKind, parseAgentBlock } from "./AgentBlocks";
import { CouncilResult } from "../council/CouncilRun";
import type { AgentBlock } from "./AgentBlocks";
import { BlockBubble, BubbleSide, MessageBubble } from "./MessageBubble";
import { agentIconOf } from "../layout/TabIcons";
import { questionLabel } from "../subagents/Rows";
import { LightbulbIcon } from "lucide-react";
import { TOOL_ICONS } from "../kinds/KindIcons";
import { toolIconKindOf } from "./ToolIcons";
import { Trace, TraceChevron, TraceCollapsible, TraceIcon, TraceCollapsibleContent, TraceCollapsibleTrigger, TraceLine, TraceTitle } from "@/components/ui/trace";
import type { ToolView } from "../../feed/Reducer";
import type { TurnView } from "../../feed/TurnView";
import { show } from "../../lib/Json";
import { Markdown } from "../markdown/Markdown";
import { bashTitle, bashView, reasoningLine, toolLine, toolPresentationOutcome } from "./Adapter";
import type { BashView } from "./Adapter";
import { stepsHint } from "../settings/TypeSettings";
import { Slot, SlotEntry, useSlot } from "../../slots/Slot";
import { UiSlot } from "../../slots/Slots";
import { agentLabel, agentResultLabel, agentToolLabel, delegationGroupsOf, GroupKind, requestInputOf } from "../subagents/Rows";
import { markOf, taskOf } from "../subagents/States";
import { useDelegatesOfRoot } from "../subagents/useDelegates";
import { taskLine } from "../sidebar/Agents";
import { AgentAvatar } from "./AgentAvatar";
import { entriesOfDelegations, entriesOfResults, Phases, SubAgentGroup } from "./SubAgentRows";
import { QUESTION_TOOL } from "./ComposerContextMenuAsk";
import { openedTerminal } from "../terminal/OpenedTerminal";
import { TerminalCard } from "../terminal/TerminalCard";
import { workOf } from "../../feed/TurnWork";
import { WorkLayout } from "./WorkDrawer";
import { TurnPartToolApproval, TurnPartToolQuestion } from "./TurnPartToolAsks";
import { MessageAttachmentCard } from "../attachments/MessageAttachmentCard";
import type { MessageAttachment } from "../attachments/MessageAttachments";

// One `TurnView` through the shadcn chat patterns: the person's text in a Message and Bubble, the reasoning and each tool call as a
// Trace line, the model's text through `Markdown` (the sanitising rule of docs/APP.md). Tool input and output stay plain text in a Code
// Block: they are untrusted and are never rendered as markdown or HTML.

/** The text of a tool call (its request or its result) in a Code Block: cut after 15 lines with "Show full message", and scrolled in a box of `EXPANDED_MAX_HEIGHT` when expanded (docs/APP.md, "Long messages"). */
function ToolText({ messageKey, text }: { readonly messageKey: string; readonly text: string }): ReactNode {
  return <ClampedContent as="pre" messageKey={messageKey} text={text} toggleSide="start" expandedScroll bleed="0.625rem" className="px-2.5 pt-1.5 pb-2.5" bodyClassName="font-mono leading-relaxed whitespace-pre-wrap break-words" />;
}

/** A shell call: the command with its folder and how it ended, then its output. Text only, never markup. */
function BashBlocks({ view, failed, callKey }: { readonly view: BashView; readonly failed: boolean; readonly callKey: string }): ReactNode {
  const ending = view.timedOut ? "timed out" : view.aborted ? "aborted" : view.exit === null ? "no exit code" : `exit ${view.exit}`;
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

/** A message's files in their own row above its bubble (outside it): right-aligned for the person, left-aligned for the agent. */
/** The person's text with its known `$skill` and `@path` tokens drawn as chips; the text itself is unchanged. A list that is not ready leaves plain text. */
function UserText({ text }: { readonly text: string }): ReactNode {
  const catalogue = useKnownReferences();
  if (catalogue.status !== CatalogueStatus.Ready) return <span>{text}</span>;
  return (
    <span>
      {splitMessageText(text, catalogue).map((segment, index) => (segment.type === SegmentType.Text ? <Fragment key={index}>{segment.text}</Fragment> : <ReferenceChip key={index} kind={segment.kind} id={segment.id} label={segment.label} />))}
    </span>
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

function ToolTraceDetails({ tool, sessionId, turnId, shell, failed, agentCall }: {
  tool: ToolView; sessionId: string; turnId: string; shell: BashView | null; failed: boolean; agentCall: boolean;
}): ReactNode {
  // The first matching plugin can replace the request and result blocks.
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

export function ToolTrace({ tool, sessionId = "", turnId = "", disclosure }: {
  tool: ToolView; sessionId?: string; turnId?: string; disclosure?: { open: boolean; setOpen: (open: boolean) => void };
}) {
  const shell = bashView(tool);
  const outcome = toolPresentationOutcome(tool, shell);
  const failed = outcome.status === "failed" || outcome.status === "denied";
  // Every tool row starts closed, a failure included. An explicit choice survives streaming updates and later results.
  const [local, setLocal] = useState<{ readonly callId: string; readonly open: boolean } | null>(null);
  const open = disclosure?.open ?? (local?.callId === tool.callId && local.open);
  const setOpen = disclosure?.setOpen ?? ((open: boolean) => setLocal({ callId: tool.callId, open }));
  const line = toolLine(tool, outcome);
  const iconKind = toolIconKindOf(tool.name, shell, outcome);
  const input = requestInputOf(tool.name, tool.input);
  const Icon = TOOL_ICONS[iconKind];
  // a shell call is titled by its command, as a terminal shows it
  const base = shell === null || shell.command === "" ? line.title : line.title.replace(tool.name, () => `$ ${bashTitle(shell.command)}`);
  // A call that is still starting (queued, waiting or running) names the input it asked for instead of the generic tool name; the words before it ("Running file_read") stay its title and accessible name, and the icon names the tool.
  const action = agentToolLabel(tool);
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
            {agentCall ? <TraceChevron /> : null}
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent className="flex flex-col gap-2">
          <ToolTraceDetails tool={tool} sessionId={sessionId} turnId={turnId} shell={shell} failed={failed} agentCall={agentCall} />
        </TraceCollapsibleContent>
      </TraceCollapsible>
      {opened === null ? null : <TerminalCard terminal={opened} />}
    </Trace>
  );
}

/** The ids of a block as small metadata: its status, its job and its session. */
function blockMeta(block: AgentBlock): string[] {
  return [block.ending, block.job === null ? null : `job ${block.job}`, block.session === null ? null : `session ${block.session}`].filter((part): part is string => part !== null);
}

/** The words `toolLine` puts before a tool name while the call has not finished: a queued, waiting or running call is a starting one. */
const STARTING_TITLE = /^(Queued|Waiting for approval|Running) /;

const PLAIN_LABEL: Readonly<Record<AgentBlockKind, string>> = { [AgentBlockKind.Question]: "Question from a sub-agent", [AgentBlockKind.Result]: "Sub-agent result", [AgentBlockKind.Council]: "Council" };

/** A block of an unknown sender (no session, or no chat to look it up in) or whose delegate is not listed: the generic robot and the plain label. */
function PlainBlockBubble({ block, clampKey }: { readonly block: AgentBlock; readonly clampKey: string }): ReactNode {
  return <BlockBubble icon={agentIconOf(null)} label={PLAIN_LABEL[block.kind]} text={block.text} meta={blockMeta(block)} clampKey={clampKey} />;
}

/** The block of a sub-agent: its avatar (type and state) and its name in the label, read from the delegates of the chat tree by the block's session. */
function NamedBlockBubble({ block, sessionId, session, clampKey }: { readonly block: AgentBlock; readonly sessionId: string; readonly session: string; readonly clampKey: string }): ReactNode {
  const delegates = useDelegatesOfRoot(sessionId).query.data ?? [];
  const item = delegates.find((one) => one.id === session);
  if (item === undefined) {
    return <PlainBlockBubble block={block} clampKey={clampKey} />;
  }
  const mark = block.kind === AgentBlockKind.Question ? undefined : markOf({ state: item.agentState, cause: item.agentStateCause });
  const task = item.title !== null && item.title !== "" ? taskOf(item) : taskLine(item.task);
  // A question reads "Question from <Agent>", a result keeps its heading and the task it was given.
  const label = block.kind === AgentBlockKind.Question ? questionLabel(item.agentRef) : [agentResultLabel(item.agentRef), task].filter((part) => part !== "").join(" · ");
  return <BlockBubble icon={agentIconOf(item.agentRef)} lead={<AgentAvatar agentRef={item.agentRef} mark={mark} />} label={label} text={block.text} meta={blockMeta(block)} clampKey={clampKey} />;
}

/** A question from a sub-agent: the agent's avatar and icon and "Question from <Agent>", the chevron right after the label, then the question in its bubble (folded, closed at first). Its own component so the open state lives with the row. */
function QuestionRow({ block, sessionId, clampKey }: { readonly block: AgentBlock; readonly sessionId: string | undefined; readonly clampKey: string }): ReactNode {
  const [open, setOpen] = useState(true);
  const delegates = useDelegatesOfRoot(sessionId === undefined || sessionId === "" ? null : sessionId).query.data ?? [];
  const item = block.session === null ? undefined : delegates.find((one) => one.id === block.session);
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
  /** Replaces the person's bubble (the edit form). */
  readonly userContent?: ReactNode;
  /** After the agent's text and tool calls, inside its message (inline approvals). */
  readonly children?: ReactNode;
  /** Under the agent's message (state, usage, actions). */
  readonly footer?: ReactNode;
  /** Under the person's message (copy, edit, versions). */
  readonly userFooter?: ReactNode;
  /** The session's type: the step-limit message names where to change it. */
  readonly sessionType?: string | null;
  /** The session, for what a plugin's tool renderer may read. */
  readonly sessionId?: string;
  /** Display name of a non-default harness ("Codex"); for the activity line a harness still preparing its turn shows. */
  readonly harnessName?: string | null;
};

export function TurnMessages({ view, userContent, children, footer, userFooter, sessionType, sessionId, harnessName = null }: TurnMessagesProps) {
  const hint = stepsHint(view.state, view.error, sessionType);
  const delegationGroups = delegationGroupsOf(view);
  // Launch rows can change component or move into a group when their handles arrive.
  const [openedCalls, setOpenedCalls] = useState<Readonly<Record<string, boolean>>>({});
  const setCallOpen = (callId: string, open: boolean) => setOpenedCalls((current) => ({ ...current, [callId]: open }));
  // The rendered group can move to an earlier call when its handle arrives.
  const [launchGroupChoices, setLaunchGroupChoices] = useState<readonly { open: boolean; members: ReadonlySet<string> }[]>([]);
  const setLaunchGroupOpen = (members: ReadonlySet<string>, open: boolean) =>
    setLaunchGroupChoices((choices) => [
      { open, members },
      ...choices.filter((choice) => ![...choice.members].every((callId) => members.has(callId))),
    ]);
  const launchDetails = (callId: string): ReactNode => {
    const tool = view.tools[callId];
    return tool === undefined ? null : <ToolTraceDetails tool={tool} sessionId={sessionId ?? ""} turnId={view.turnId} shell={null} failed={false} agentCall />;
  };
  // What a plugin's note around a message may read (docs/specs/UI_SLOTS.md, "Context"). The slots add around the built-in content, never over it.
  const turn = { sessionId: sessionId ?? "", turnId: view.turnId, turnState: view.state, sessionType: sessionType ?? null, route: "chat" };
  // A delegate's question that starts a turn on its own (no result it reports back) is the question row "Question from <Agent>", not the plain block bubble.
  // One user message: a block an agent sent (a delegate's question) is that agent's message, a left bubble with its icon, not the person's.
  const userRow = (message: (typeof view.userMessages)[number], index: number): ReactNode => {
    if (message.text === "" && message.attachments.length === 0 && (index !== 0 || userContent === undefined)) return null;
    const agent = index === 0 && userContent !== undefined ? { block: null, rest: message.text } : parseAgentBlock(message.text);
    const text = agent.block === null ? message.text : agent.rest;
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
              {(message.skills ?? []).length === 0 ? null : (
                <div role="group" aria-label="Skills" className="flex max-w-full flex-wrap justify-end gap-1">
                  {(message.skills ?? []).map((name, at) => <Badge key={`${name}:${at}`} variant="secondary">${name}</Badge>)}
                </div>
              )}
              {(index === 0 ? userContent : undefined) ?? (text === "" ? null : (
                <MessageBubble side={BubbleSide.Right}>
                  <ClampedContent messageKey={`${view.turnId}:${message.messageId ?? index}:user`}>
                    <UserText text={text} />
                  </ClampedContent>
                </MessageBubble>
              ))}
              <Slot slot={UiSlot.TurnUserMessageAfter} ctx={turn} />
              {index !== 0 || userFooter === undefined ? null : <MessageFooter className="justify-end gap-1 px-0">{userFooter}</MessageFooter>}
            </MessageContent>
          </MessageRow>
        )}
      </Fragment>
    );
  };
  // What came in while the turn worked is drawn in its place among the parts (the reports of sub-agents too); the turn's own opening, its first message and the
  // reports that started it, is above them. Reasoning is a part like the rest: a collapsed "Thought" once said, a running "Thinking" line while it streams.
  const reported = new Set(view.parts.flatMap((part) => (part.kind === "report" ? part.results.map((one) => one.job_id) : [])));
  const opening = view.delegateResults.filter((one) => !reported.has(one.job_id));
  // A delegate's question that is the turn's own message (the turn was not started by a job result) is the question row "Question from <Agent>", not the plain block bubble.
  const asked = view.trigger === null && view.delegateResults.length === 0;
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
            <TraceCollapsibleContent className="whitespace-pre-wrap text-sm text-muted-foreground">{text}</TraceCollapsibleContent>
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
            <SubAgentGroup kind={GroupKind.Reported} entries={entriesOfResults(opening)} sessionId={sessionId ?? ""} />
          </MessageContent>
        </Message>
      )}
      {view.userMessages.slice(0, 1).map((message, index) => userRow(message, index))}
      <MessageRow className="flex-col">
        <MessageContent className="gap-2">
          <Slot slot={UiSlot.TurnAssistantMessageBefore} ctx={turn} />
          <MessageAttachments attachments={view.attachments} align="start" />
          <WorkLayout
            view={view}
            work={workOf(view)}
            harnessName={harnessName}
            tail={view.reasoning === "" ? null : thought(view.reasoning, view.live, "thinking")}
            nodes={view.parts.map((part, index) => {
            switch (part.kind) {
              case "text":
                return <Markdown key={`p${index}`}>{part.text}</Markdown>;
              case "reasoning":
                return thought(part.text, false, `p${index}`);
              case "user":
                // a message said while the turn worked: the person's (or an agent's block) row, drawn where it was said
                return (
                  <div key={`p${index}`} className="flex w-full flex-col items-end gap-2">
                    {userRow(part.message, 1)}
                  </div>
                );
              case "report":
                return <SubAgentGroup key={`p${index}`} kind={GroupKind.Reported} entries={entriesOfResults(part.results)} sessionId={sessionId ?? ""} />;
              case "tool": {
                const group = delegationGroups.get(index);
                if (group !== undefined) {
                  if (group.length === 0) return null;
                  const members = new Set(group.map(({ callId }) => callId));
                  const groupOpen = launchGroupChoices.find((choice) => group.some(({ callId }) => choice.members.has(callId)))?.open;
                  return (
                    <SubAgentGroup
                      key={part.callId} kind={GroupKind.KickedOff} entries={entriesOfDelegations(group)} sessionId={sessionId ?? ""}
                      launch={{ opened: openedCalls, setOpen: setCallOpen, details: launchDetails, groupOpen, setGroupOpen: (open) => setLaunchGroupOpen(members, open) }}
                    />
                  );
                }
                const tool = view.tools[part.callId];
                return tool === undefined ? null : (
                  <ToolTrace key={part.callId} tool={tool} sessionId={sessionId ?? ""} turnId={view.turnId} disclosure={
                    agentToolLabel(tool) === null ? undefined : { open: openedCalls[part.callId] ?? false, setOpen: (open) => setCallOpen(part.callId, open) }
                  } />
                );
              }
              default:
                return assertNever(part, "turn part");
            }
          })}
          />
          {view.streaming === "" ? null : <Markdown streaming>{view.streaming}</Markdown>}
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
