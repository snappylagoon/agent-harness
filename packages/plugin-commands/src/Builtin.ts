import { SessionActionErrorCode } from "@agent-harness/core";
import type { AiCaller } from "@agent-harness/core";
import { CommandAccess, CommandArgumentType, CommandKind, CommandOrigin, definePlugin, PluginCapability } from "@agent-harness/kernel";
import type { CommandValues, ICommandArgument, ICommandContext, ICommandEntry, ICommandOutcome } from "@agent-harness/kernel";

import type { ClientAction } from "./ClientActions";

export interface ICommandHost {
  getSession(input: { caller: AiCaller; sessionId: string }): Promise<{ session: { id: string; title: string | null; state: string; labels: Record<string, string> }; head: { id: string; state: string } | null; turnCount: number }>;
  updateSession(input: { caller: AiCaller; sessionId: string; title?: string | null; state?: "active" | "closed"; labels?: Record<string, string> }): Promise<unknown>;
  deleteSession(input: { caller: AiCaller; sessionId: string }): Promise<{ deleted: boolean }>;
  branchFromMessage(input: { caller: AiCaller; sessionId: string; messageId: string }): Promise<{ session: { id: string; title: string | null }; copiedTurns: number }>;
  getTurn(input: { caller: AiCaller; sessionId: string; turnId: string }): Promise<{ messages: readonly { id: string; message: { role: { value: string } } }[] }>;
  startRegenerate(input: { caller: AiCaller; sessionId: string; turnId: string }): Promise<{ turn: { id: string } }>;
  cancelTurn(input: { caller: AiCaller; sessionId: string }): Promise<{ turn: { id: string; state: string } | null }>;
  steer(input: { caller: AiCaller; sessionId: string; message: string; mode?: "inject" | "redirect" }): Promise<{ queued: boolean }>;
  listPendingApprovals(input: { caller: AiCaller; sessionId: string }): Promise<readonly { askId: string; tool: string; title: string; raisedSessionId: string }[]>;
  answerApproval(input: { caller: AiCaller; sessionId: string; askId: string; raisedSessionId?: string; approved: boolean; reason?: string }): Promise<unknown>;
  updateSessionSettings(input: { caller: AiCaller; sessionId: string; config?: object; unset?: readonly string[] }): Promise<{ changed: boolean }>;
  addMemory(input: { caller: AiCaller; sessionId: string; kind: string; statement: string }): Promise<{ memory: { statement: string } }>;
  listMemory(input: { caller: AiCaller; sessionId: string }): Promise<{ items: readonly { id: string; statement: string }[] }>;
  removeMemory(input: { caller: AiCaller; sessionId: string; memoryId: string }): Promise<{ removed: boolean }>;
  sessionWorkspace(input: { caller: AiCaller; sessionId: string }): Promise<{ path: string | null; exists: boolean }>;
  runSessionOperation(input: { caller: AiCaller; sessionId: string; operation: string; input?: { title?: string; guidance?: string } }): Promise<{ run: { id: string }; result: unknown }>;
  exportSession(input: { caller: AiCaller; sessionId: string; format?: "markdown" | "json"; name?: string }): Promise<{ path: string; bytes: number; format: string }>;
}

const FRIENDLY: ReadonlySet<string> = new Set(Object.values(SessionActionErrorCode));

export async function friendly(work: () => Promise<ICommandOutcome>): Promise<ICommandOutcome> {
  try {
    return await work();
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string" && FRIENDLY.has(code)) {
      return refused((error as Error).message);
    }
    throw error;
  }
}

export const compactCount = (count: number): string => (count < 1000 ? String(count) : `${(count / 1000).toFixed(1)}k`);

export const hostOf = (context: ICommandContext): ICommandHost => context.host as ICommandHost;
export const callerOf = (context: ICommandContext): AiCaller => context.caller as AiCaller;

export const done = (message: string, ...effects: string[]): ICommandOutcome => ({ ok: true, message, effects });
export const refused = (message: string): ICommandOutcome => ({ ok: false, message });

const argument = (type: ICommandArgument["type"], name: string, description: string, required: boolean, choices?: readonly string[]): ICommandArgument => ({
  name,
  description,
  required,
  type,
  ...(choices === undefined ? {} : { choices }),
});
export const text = (name: string, description: string, required = false): ICommandArgument => argument(CommandArgumentType.String, name, description, required);
export const choice = (name: string, description: string, choices: readonly string[], required = false): ICommandArgument => argument(CommandArgumentType.Enum, name, description, required, choices);
export const sessionArgument = (name: string, description: string): ICommandArgument => argument(CommandArgumentType.Session, name, description, true);

type Common = Pick<ICommandEntry, "description" | "arguments" | "argumentHint" | "requires" | "confirm">;

export function action(access: ICommandEntry["access"], common: Common, handler: (values: CommandValues, context: ICommandContext) => ICommandOutcome | Promise<ICommandOutcome>): ICommandEntry {
  return { kind: CommandKind.Action, access, ...common, handler };
}

export function client(clientAction: ClientAction, common: Pick<ICommandEntry, "description" | "arguments" | "argumentHint">): ICommandEntry {
  return { kind: CommandKind.Client, access: CommandAccess.Read, ...common, clientAction };
}

export function prompt(access: ICommandEntry["access"], common: Common, template: string): ICommandEntry {
  return { kind: CommandKind.Prompt, access, ...common, template };
}

export function domain(name: string, entries: Readonly<Record<string, ICommandEntry>>) {
  return definePlugin<Record<string, never>>({
    name,
    inject: ["commands"],
    capabilities: [PluginCapability.ContributeCommands],
    apply(ctx) {
      for (const [id, entry] of Object.entries(entries)) {
        ctx.commands.register(id, { ...entry, origin: CommandOrigin.Builtin }, ctx);
      }
    },
  });
}
