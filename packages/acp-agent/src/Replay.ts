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


type Rec = Record<string, unknown>;
const isRecord = (value: unknown): value is Rec => typeof value === "object" && value !== null;
const str = (value: unknown): string | null => (typeof value === "string" ? value : null);
const list = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);

const HIDDEN_TEXT_SOURCES: ReadonlySet<string> = new Set(["skill", "command"]);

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

export function commandsToAvailable(commands: readonly unknown[], skills: readonly unknown[], prompts: readonly unknown[] = []): AcpAvailableCommand[] {
  const out: AcpAvailableCommand[] = [];
  for (const item of skills) {
    if (!isRecord(item) || str(item.name) === null) {
      continue;
    }
    const names = list(item.inputs).filter(isRecord).map((a) => str(a.name)).filter((n): n is string => n !== null);
    out.push(available(`${AcpCommandPrefix.Skill}${str(item.name)!}`, str(item.description), names.map((n) => `<${n}>`).join(" ")));
  }
  for (const item of prompts) {
    if (!isRecord(item) || str(item.name) === null || item.enabled === false) {
      continue;
    }
    const hint = str(item.argumentHint) ?? "";
    const names = list(item.arguments).filter(isRecord).map((a) => str(a.name)).filter((n): n is string => n !== null);
    out.push(available(`${AcpCommandPrefix.Prompt}${str(item.name)!}`, str(item.description), hint !== "" ? hint : names.map((n) => `<${n}>`).join(" ")));
  }
  for (const item of commands) {
    if (!isRecord(item) || str(item.name) === null || item.enabled === false || item.allowed === false) {
      continue;
    }
    const hint = str(item.argumentHint) ?? "";
    const names = list(item.arguments).filter(isRecord).map((a) => str(a.name)).filter((n): n is string => n !== null);
    out.push(available(`${AcpCommandPrefix.Command}${str(item.name)!}`, str(item.description), hint !== "" ? hint : names.map((n) => `<${n}>`).join(" ")));
  }
  return out;
}

const available = (name: string, description: string | null, hint: string): AcpAvailableCommand => ({
  name,
  description: description ?? "",
  ...(hint === "" ? {} : { input: { hint } }),
});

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
