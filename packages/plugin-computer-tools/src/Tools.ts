import { z } from "zod";
import { ComputerUnavailableReason, Service, definePlugin, registerTurnTools } from "@agent-harness/kernel";
import type { Context, IComputerAutomationPort, IComputerGeneration, IComputerUseService, TurnToolRow, TurnToolsQuery } from "@agent-harness/kernel";
import { HostedTool, AiToolFiles, AiToolSpecSchema, AiToolErrorKind, aiToolError, modelSchemaOf, AiToolUnion } from "@agent-harness/agent";
import { AiErrorCode, AiFileSchema, ComputerActionKind, ComputerGrantMode, COMPUTER_CONTROLLER_LIMITS } from "@agent-harness/core";
import { computerToolDescriptions } from "./Descriptions";
import { COMPUTER_CAPABILITIES, ComputerLimit, ComputerPlugin, ComputerRule, ComputerTool } from "./Names";
import type { SecretRedactor } from "./Fence";
import { computerActionToolView } from "./View";

const id = z.string().min(1).max(256), epoch = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const target = { target_id: id, expected_target_epoch: epoch };
const element = { ...target, snapshot_id: id, element_ref: id };
const schemas = {
  [ComputerTool.Apps]: z.strictObject({}),
  [ComputerTool.Attach]: z.strictObject({ window_id: id, mode: z.enum(ComputerGrantMode) }),
  [ComputerTool.Snapshot]: z.strictObject(target),
  [ComputerTool.Click]: z.strictObject(element),
  [ComputerTool.Type]: z.strictObject({ ...element, text: z.string().min(1).max(COMPUTER_CONTROLLER_LIMITS.typeChars).refine(text => text.isWellFormed(), "text must be well-formed") }),
  [ComputerTool.Key]: z.strictObject({ ...target, key: z.string().min(1).max(64).refine(key => key.isWellFormed(), "key must be well-formed") }),
  [ComputerTool.Screenshot]: z.strictObject(target),
  [ComputerTool.Close]: z.strictObject(target),
};
type DescribedTool = keyof typeof schemas;
/** One computer action as the port takes it (checked by `command` first). */
type ComputerAction = { kind: string; [field: string]: unknown };
function command(name: DescribedTool, raw: Record<string, unknown>, port?: ComputerPort): { targetId?: string; action: ComputerAction } {
  switch (name) {
    case ComputerTool.Apps: schemas[name].parse(raw); return { action: { kind: ComputerActionKind.Apps } };
    case ComputerTool.Attach: { const input = schemas[name].parse(raw); return { action: { kind: ComputerActionKind.Attach, windowId: input.window_id, mode: input.mode } }; }
    case ComputerTool.Snapshot: { const input = schemas[name].parse(raw); return { targetId: input.target_id, action: { kind: ComputerActionKind.Snapshot, expectedTargetEpoch: input.expected_target_epoch, maxNodes: ComputerLimit.MaxNodes, maxTextChars: ComputerLimit.MaxTextChars } }; }
    case ComputerTool.Click: { const input = schemas[name].parse(raw); return { targetId: input.target_id, action: { kind: ComputerActionKind.Click, expectedTargetEpoch: input.expected_target_epoch, snapshotId: input.snapshot_id, elementRef: input.element_ref } }; }
    case ComputerTool.Type: { const input = schemas[name].parse(raw); port?.checkSecrets(input.text); return { targetId: input.target_id, action: { kind: ComputerActionKind.Type, expectedTargetEpoch: input.expected_target_epoch, snapshotId: input.snapshot_id, elementRef: input.element_ref, text: input.text } }; }
    case ComputerTool.Key: { const input = schemas[name].parse(raw); return { targetId: input.target_id, action: { kind: ComputerActionKind.Key, expectedTargetEpoch: input.expected_target_epoch, key: input.key } }; }
    case ComputerTool.Screenshot: { const input = schemas[name].parse(raw); return { targetId: input.target_id, action: { kind: ComputerActionKind.Screenshot, expectedTargetEpoch: input.expected_target_epoch } }; }
    case ComputerTool.Close: { const input = schemas[name].parse(raw); return { targetId: input.target_id, action: { kind: ComputerActionKind.Close, expectedTargetEpoch: input.expected_target_epoch } }; }
  }
}

/** What the model reads for each reason computer control is unavailable (a tool result, not a tool description). */
const UNAVAILABLE_TEXT: Readonly<Record<string, string>> = {
  [ComputerUnavailableReason.NoTurn]: "no active turn for this call",
  [ComputerUnavailableReason.NoController]: "the desktop app has not connected its computer controller yet",
  [ComputerUnavailableReason.Os]: "this operating system is not supported",
  [ComputerUnavailableReason.ElevatedHost]: "the host runs with elevated rights",
};
export const computerUnavailableText = (reason: string): string => UNAVAILABLE_TEXT[reason] ?? "computer control is not available";

/** What a refused or stopped computer call says: the rule that refused (the error's own message, which never carries input or secrets) and what the person can do. No successful action is implied. */
export function computerRefusalText(error: unknown): string {
  let rule = error instanceof Error && error.message !== "" ? error.message : "unknown rule";
  const issues = error !== null && typeof error === "object" && "issues" in error && Array.isArray(error.issues) ? (error.issues as { path?: unknown[]; message?: string }[]) : null;
  if (issues?.[0]) rule = `invalid input ${(issues[0].path ?? []).join(".")}: ${issues[0].message ?? ""}`;
  rule = rule.replace(/^rule: /, "").slice(0, 240);
  const hint = new RegExp(ComputerRule.Unavailable).test(rule) ? "computer control is not available for this turn (see the reason); do not retry or switch to another route silently" : rule.includes(ComputerRule.DriveUnavailable) ? "drive mode is not available yet: tell the person, and use observe (read only) instead" : rule.includes(ComputerRule.GateDenied) ? "name the rule that refused this action to the person; they can do it themselves, or change the request to one the rules allow. Do not retry the same action or look for a way around the rule" : /grant|consent|window/i.test(rule) ? "ask the person to grant this window" : "take a fresh snapshot, or tell the person what was refused";
  return `Computer request refused or stopped: ${rule}. To continue: ${hint}. No successful action is implied.`;
}
/** The access of a computer tool: reading and capturing are `read`, every other action `write`. */
export const computerToolAccess = (name: string): "read" | "write" => name === ComputerTool.Apps || name === ComputerTool.Snapshot || name === ComputerTool.Screenshot ? "read" : "write";
/** The computer tools as the catalogue lists them (`tools.list`): turn tools, built per turn, never in the registry. The same rows for every query variant. */
export const computerToolCatalogue = (_query?: TurnToolsQuery): readonly TurnToolRow[] =>
  Object.entries(computerToolDescriptions).map(([name, description]) => ({ name, description, access: computerToolAccess(name) }));

/** The port as the plugin reads it: `ctx.computerAutomation`, read at each use (the host provides it; a grant check runs at each verb). */
interface ComputerPort { begin: IComputerAutomationPort["begin"]; beginWhenBound?: IComputerAutomationPort["beginWhenBound"]; redact(text: string): string; checkSecrets(text: string): void }

/**
 * The computer tools of one turn, built on the port. Nothing here waits on the database. Port present but unavailable: the tools are still offered
 * and every call is refused loudly with the reason, never silently absent. The relay, the journal, the bus and the consent stay behind the port.
 */
export function computerTurnTools(port: ComputerPort, session: { readonly id: string }, turnId: string | undefined, only?: readonly string[]) {
  /** Only a generation is kept for the turn. A refusal is never kept: a bind that arrives later (the app binds after the turn started) counts at the next call. */
  let started: IComputerGeneration | undefined;
  let pending: Promise<ReturnType<ComputerPort["begin"]>> | undefined;
  const generation = async (signal: AbortSignal): Promise<IComputerGeneration> => {
    if (started === undefined) {
      pending ??= Promise.resolve(port.beginWhenBound === undefined ? port.begin(session.id, turnId) : port.beginWhenBound(session.id, turnId, signal)).finally(() => { pending = undefined; });
      const result = await pending;
      if ("unavailable" in result) throw new Error(`rule: ${ComputerRule.Unavailable}: ${result.reason}: ${computerUnavailableText(result.reason)}`);
      started ??= result;
    }
    return started;
  };
  const live = (): IComputerGeneration | undefined => started;
  const secrets: SecretRedactor = port;
  const tools = Object.entries(computerToolDescriptions).filter(([name]) => only === undefined || only.includes(name)).map(([key, description]) => {
    const name = key as DescribedTool;
    return new HostedTool(AiToolSpecSchema.parse({ tool: { name, description, inputSchema: modelSchemaOf(schemas[name]) }, access: computerToolAccess(name), timeoutSeconds: ComputerLimit.TimeoutSeconds }), async (raw, caller, where) => {
      if (!caller || where.conversationId !== session.id.replaceAll("-", "")) return aiToolError(AiToolErrorKind.Denied, AiErrorCode.NoSession, ComputerRule.NoBinding, false);
      let prepared = false;
      try {
        const active = await generation(where.signal);
        active.check();
        const parsed = command(name, raw, port);
        const actionId = await active.prepare({ callId: where.callId, caller, signal: where.signal, ...(parsed.targetId === undefined ? {} : { targetId: parsed.targetId }), action: parsed.action });
        prepared = true;
        const view = computerActionToolView(await active.await(actionId, where.signal), secrets);
        const output = JSON.stringify(view);
        if (output.length > ComputerLimit.OutputChars) return aiToolError(AiToolErrorKind.Input, AiErrorCode.InvalidInput, ComputerRule.OutputCeiling, false);
        const captureId = name === ComputerTool.Screenshot && "capture_id" in view ? String(view.capture_id) : undefined;
        const picture = captureId === undefined ? null : await active.pixels(captureId, caller).catch(() => null); // a failed read of the pixels means the manifest only
        return picture === null ? output : new AiToolFiles(output, [AiFileSchema.parse({ mediaType: picture.mediaType, source: { kind: "bytes", data: picture.data } })]);
      } catch (error) {
        if (prepared) await live()?.cancelAll().catch(() => undefined); // deadline reconciliation retains any unconfirmed native custody
        const code = error !== null && typeof error === "object" && "code" in error ? String(error.code) : AiErrorCode.InvalidInput;
        return aiToolError(AiToolErrorKind.Denied, code, computerRefusalText(error), false);
      }
    });
  });
  return { tools: new AiToolUnion(tools), cleanup: async () => { await live()?.cancelAll(); } };
}

/** Service provided by `computer-tools` (`ctx.computerUse`) so downstream plugins (e.g. `computer-use-dictation`) can `inject: ["computerUse"]`. */
class ComputerUseService extends Service implements IComputerUseService {
  constructor(ctx: Context, private readonly active: ReadonlyMap<string, ReadonlySet<() => Promise<void>>>) {
    super(ctx, "computerUse");
  }
  isActive(): boolean { return this.active.size > 0; }
  activeSessions(): readonly string[] { return [...this.active.keys()]; }
  async cancelAll(): Promise<void> {
    const tasks: Promise<void>[] = [];
    for (const set of this.active.values()) for (const cancel of set) tasks.push(cancel().catch(() => undefined));
    await Promise.all(tasks);
  }
}

export default definePlugin({
  name: ComputerPlugin.Name,
  inject: ["turnTools"],
  capabilities: [...COMPUTER_CAPABILITIES],
  apply(ctx) {
    const active = new Map<string, Set<() => Promise<void>>>();
    new ComputerUseService(ctx, active);
    registerTurnTools(ctx, {
      id: ComputerPlugin.TurnTools,
      list: query => computerToolCatalogue(query),
      factory: (session, services) => {
        const port = (ctx as unknown as { computerAutomation?: ComputerPort }).computerAutomation;
        if (port === undefined) return undefined;
        const built = computerTurnTools(port, session, services.turnId);
        let bucket = active.get(session.id);
        if (bucket === undefined) { bucket = new Set(); active.set(session.id, bucket); }
        const cancel = () => built.cleanup();
        bucket.add(cancel);
        return {
          tools: built.tools,
          cleanup: async () => {
            bucket?.delete(cancel);
            if (bucket?.size === 0) active.delete(session.id);
            await built.cleanup();
          },
        };
      },
    });
  },
});
