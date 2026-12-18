import {
  AcpContentBlockType,
  AcpSessionUpdateKind,
  type AcpAvailableCommand,
  type AcpSessionUpdate,
} from "@agent-harness/acp";
import { AiAgentEventKind } from "@agent-harness/agent";
import { AiToolCallState } from "@agent-harness/agent/ToolAuthorization";
import { AcpCommandPrefix, AcpModeId, AghaDeltaKind } from "./Constants.ts";
import { newTranslateContext, translateFeedEvent, type FeedEvent, type TranslateContext } from "./Translate.ts";

/**
 * Stored history to ACP, for `session/load` and the command list. All pure: the host fetches (`sessions.transcript`,
 * `commands.list`, `skills.list`, `sessions.settings.get`), these turn the answers into `session/update` payloads.
 *
 * The transcript is read as the SDK gives it (camelCase, the wire's `TranscriptTurn`), defensively: a part it does not know is skipped.
 * Assistant text, reasoning and tool calls go through `translateFeedEvent` as synthetic feed events, so a replayed turn and a live
 * one show the same updates; only the user's message (not in the feed) is built here.
 */

type Rec = Record<string, unknown>;
const isRecord = (value: unknown): value is Rec => typeof value === "object" && value !== null;
const str = (value: unknown): string | null => (typeof value === "string" ? value : null);
const list = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);

/** The text parts the model reads but the person never typed (a skill body, a command's expansion) are not shown. */
const HIDDEN_TEXT_SOURCES: ReadonlySet<string> = new Set(["skill", "command"]);

/** The tool call states that mean "no result will come". */
const NO_RESULT_STATES: ReadonlySet<string> = new Set([AiToolCallState.Failed, AiToolCallState.Denied, AiToolCallState.Canceled]);

type OpenCall = { readonly name: string; readonly input: unknown };

function userUpdates(content: readonly unknown[]): AcpSessionUpdate[] {
  const out: AcpSessionUpdate[] = [];
  for (const part of content) {
    if (!isRecord(part) || part.kind !== "text" || typeof part.text !== "string" || part.text === "") {
      continue;
    }
    const source = isRecord(part.source) ? str(part.source.kind) : null;
    if (source !== null && HIDDEN_TEXT_SOURCES.has(source)) {
      continue;
    }
    out.push({ sessionUpdate: AcpSessionUpdateKind.UserMessageChunk, content: { type: AcpContentBlockType.Text, text: part.text } });
  }
  return out;
}

/** The updates of the stored turns, in order. `turns` are the `items` of `sessions.transcript` pages, oldest first. */
export function transcriptToUpdates(turns: readonly unknown[], sessionId = "replay"): AcpSessionUpdate[] {
  const updates: AcpSessionUpdate[] = [];
  let ctx: TranslateContext = newTranslateContext(sessionId);
  const feed = (event: FeedEvent): void => {
    const translation = translateFeedEvent(event, ctx);
    ctx = translation.ctx;
    updates.push(...translation.updates);
  };
  for (const turn of turns) {
    if (!isRecord(turn)) {
      continue;
    }
    const states = new Map<string, string>();
    for (const stored of list(turn.toolCalls)) {
      if (isRecord(stored) && str(stored.toolUseId) !== null) {
        states.set(str(stored.toolUseId)!, str(stored.state) ?? "");
      }
    }
    const open = new Map<string, OpenCall>();
    const messages = list(turn.messages)
      .filter(isRecord)
      .sort((a, b) => Number(a.sequence ?? 0) - Number(b.sequence ?? 0));
    for (const stored of messages) {
      const message = isRecord(stored.message) ? stored.message : null;
      if (message === null) {
        continue;
      }
      const content = list(message.content);
      if (message.role === "user") {
        updates.push(...userUpdates(content));
        continue;
      }
      for (const part of content) {
        if (!isRecord(part)) {
          continue;
        }
        // the stored part is open wire data (any kind a later version writes): an unknown kind is skipped, so the switch is on a plain string
        const kind = str(part.kind);
        switch (kind) {
          case "text":
          case "reasoning":
            if (message.role === "assistant") {
              feed({ kind: AiAgentEventKind.ModelDelta, delta: { kind: kind === "text" ? AghaDeltaKind.Text : AghaDeltaKind.Reasoning, text: part.text } });
            }
            break;
          case "tool_use": {
            const toolUseId = str(part.toolUseId);
            const name = str(part.name);
            if (toolUseId !== null && name !== null) {
              open.set(toolUseId, { name, input: part.input });
              feed({ kind: AiAgentEventKind.ToolCallsRequested, calls: [{ toolUseId, name, input: part.input }] });
            }
            break;
          }
          case "tool_result": {
            const toolUseId = str(part.toolUseId);
            const call = toolUseId === null ? undefined : open.get(toolUseId);
            if (toolUseId !== null && call !== undefined) {
              open.delete(toolUseId);
              const failed = part.isError === true || (states.has(toolUseId) && states.get(toolUseId) !== AiToolCallState.Succeeded);
              feed(resultEvent(toolUseId, call, failed, str(part.output) ?? ""));
            }
            break;
          }
          default:
            break;
        }
      }
    }
    // a call that ended with no result message (denied, canceled, failed): close it, so the editor shows no call that never ends
    for (const [toolUseId, call] of open) {
      const state = states.get(toolUseId) ?? "";
      if (NO_RESULT_STATES.has(state)) {
        feed(resultEvent(toolUseId, call, true, state));
      }
    }
  }
  return updates;
}

const resultEvent = (toolUseId: string, call: OpenCall, failed: boolean, output: string): FeedEvent => ({
  kind: AiAgentEventKind.ToolResult,
  call: { toolUseId, name: call.name, input: call.input, state: failed ? AiToolCallState.Failed : AiToolCallState.Succeeded, result: { output } },
});

/** `commands.list` and `skills.list` items to the editor's command list: `cmd:<name>` and `skill:<name>` (typed with a slash), with an input hint when they take input. */
export function commandsToAvailable(commands: readonly unknown[], skills: readonly unknown[]): AcpAvailableCommand[] {
  const out: AcpAvailableCommand[] = [];
  for (const item of commands) {
    if (!isRecord(item) || str(item.name) === null || item.enabled === false || item.allowed === false) {
      continue;
    }
    const hint = str(item.argumentHint) ?? "";
    const names = list(item.arguments).filter(isRecord).map((a) => str(a.name)).filter((n): n is string => n !== null);
    out.push(available(`${AcpCommandPrefix.Command}${str(item.name)!}`, str(item.description), hint !== "" ? hint : names.map((n) => `<${n}>`).join(" ")));
  }
  for (const item of skills) {
    if (!isRecord(item) || str(item.name) === null) {
      continue;
    }
    const names = list(item.inputs).filter(isRecord).map((a) => str(a.name)).filter((n): n is string => n !== null);
    out.push(available(`${AcpCommandPrefix.Skill}${str(item.name)!}`, str(item.description), names.map((n) => `<${n}>`).join(" ")));
  }
  return out;
}

const available = (name: string, description: string | null, hint: string): AcpAvailableCommand => ({
  name,
  description: description ?? "",
  ...(hint === "" ? {} : { input: { hint } }),
});

/** The permission mode a `sessions.settings.get` view runs with: `effective.agent.permissions` (`autonomous: true` is the older spelling), else manual. */
export function modeOfSettings(view: unknown): AcpModeId {
  const effective = isRecord(view) && isRecord(view.settings) ? view.settings.effective : null;
  const agent = isRecord(effective) && isRecord(effective.agent) ? effective.agent : null;
  const permissions = agent !== null && isRecord(agent.permissions) ? agent.permissions : null;
  if (permissions === null) {
    return AcpModeId.Manual;
  }
  if (permissions.autonomous === true) {
    return AcpModeId.Autonomous;
  }
  const mode = permissions.mode;
  return typeof mode === "string" && (Object.values(AcpModeId) as string[]).includes(mode) ? (mode as AcpModeId) : AcpModeId.Manual;
}
