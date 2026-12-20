import { commandInvocation } from "@agent-harness/core/Commands";
import type { MethodResult } from "@agent-harness/client-sdk";
import { isAgentError } from "@agent-harness/client-sdk";

import { assertNever } from "@agent-harness/client-sdk";
import { reasonText } from "./PickerEntries";
import type { CommandItem } from "./PickerEntries";


export type RunResult = MethodResult<"commands.run">;


export type CommandLine = { readonly name: string; readonly arguments: string };

export function parseCommandLine(text: string): CommandLine | null {
  const found = commandInvocation(text);
  return found === null ? null : { name: found.name, arguments: found.rest };
}

export function findCommand(items: readonly CommandItem[], name: string): CommandItem | null {
  return items.find((item) => item.name === name && item.standing === "active") ?? items.find((item) => item.name === name) ?? null;
}

export const LineKind = { Send: "send", Run: "run" } as const;
export type LineDecision = { readonly kind: typeof LineKind.Send } | { readonly kind: typeof LineKind.Run; readonly line: CommandLine };

export function decideLine(text: string): LineDecision {
  const line = parseCommandLine(text);
  return line === null ? { kind: LineKind.Send } : { kind: LineKind.Run, line };
}


export const OutcomeKind = { Started: "started", Notice: "notice", Client: "client" } as const;
export type Outcome =
  | { readonly kind: typeof OutcomeKind.Started; readonly turn: Extract<RunResult, { kind: "prompt" }>["turn"]; readonly text: string; readonly queued: boolean }
  | { readonly kind: typeof OutcomeKind.Notice; readonly ok: boolean; readonly message: string; readonly effects: readonly string[] }
  | { readonly kind: typeof OutcomeKind.Client; readonly action: string; readonly arguments: Readonly<Record<string, unknown>> };

export type Started = Extract<Outcome, { readonly kind: typeof OutcomeKind.Started }>;

export function outcomeOf(result: RunResult): Outcome {
  switch (result.kind) {
    case "prompt":
      return { kind: OutcomeKind.Started, turn: result.turn, text: result.text, queued: result.queued };
    case "action":
      return { kind: OutcomeKind.Notice, ok: result.ok, message: result.message, effects: result.effects };
    case "client":
      return { kind: OutcomeKind.Client, action: result.clientAction, arguments: result.arguments };
    default:
      return assertNever(result, "command result");
  }
}


export const FailureKind = {
  Confirm: "confirm",
  Usage: "usage",
  Refused: "refused",
  Failed: "failed",
} as const;
export type Failure =
  | { readonly kind: typeof FailureKind.Confirm }
  | { readonly kind: typeof FailureKind.Usage; readonly hint: string; readonly message: string }
  | { readonly kind: typeof FailureKind.Refused; readonly message: string }
  | { readonly kind: typeof FailureKind.Failed; readonly error: unknown };

const stringsOf = (value: unknown): string[] => (Array.isArray(value) ? value.filter((one): one is string => typeof one === "string") : []);

const REASONS = ["not_enabled", "disabled", "workspace_off", "colliding", "shadowed", "malformed"] as const;
const isReason = (value: unknown): value is (typeof REASONS)[number] => REASONS.includes(value as (typeof REASONS)[number]);

export function failureOf(error: unknown, line: CommandLine): Failure {
  if (!isAgentError(error)) {
    return { kind: FailureKind.Failed, error };
  }
  const details = error.details ?? {};
  switch (error.code) {
    case "command_needs_confirmation":
      return { kind: FailureKind.Confirm };
    case "command_not_found": {
      const suggestions = stringsOf(details["suggestions"]);
      return { kind: FailureKind.Refused, message: `Unknown command /${line.name}.${suggestions.length === 0 ? "" : ` Did you mean ${suggestions.map((name) => `/${name}`).join(", ")}?`}` };
    }
    case "command_not_expandable":
      return { kind: FailureKind.Refused, message: error.message };
    case "command_invalid_arguments":
      return { kind: FailureKind.Usage, hint: typeof details["hint"] === "string" ? details["hint"] : "", message: error.message };
    case "command_disabled": {
      const reason = details["reason"];
      return { kind: FailureKind.Refused, message: `/${line.name} is off: ${isReason(reason) ? reasonText(reason) : error.message}` };
    }
    case "command_forbidden":
      return { kind: FailureKind.Refused, message: details["requires_session"] === true ? error.message : `You are not allowed to run /${line.name} here.` };
    default:
      return { kind: FailureKind.Failed, error };
  }
}

export const usageText = (line: CommandLine, failure: Extract<Failure, { kind: typeof FailureKind.Usage }>): string => `Usage: /${line.name}${failure.hint === "" ? "" : ` ${failure.hint}`}. ${failure.message}`;


export const Stale = { Sessions: "sessions", Approvals: "approvals", Memory: "memory", Files: "files", Usage: "usage" } as const;
export type Stale = (typeof Stale)[keyof typeof Stale];

const EFFECT_SCOPES: Readonly<Record<string, readonly Stale[]>> = {
  session: [Stale.Sessions],
  turn: [Stale.Sessions, Stale.Usage],
  request: [Stale.Sessions],
  approval: [Stale.Approvals, Stale.Sessions],
  memory: [Stale.Memory],
  file: [Stale.Files],
  files: [Stale.Files],
};

export function staleOf(effects: readonly string[]): readonly Stale[] {
  const scopes = new Set<Stale>();
  for (const effect of effects) {
    for (const scope of EFFECT_SCOPES[effect.split(".")[0] ?? ""] ?? [Stale.Sessions]) {
      scopes.add(scope);
    }
  }
  return [...scopes];
}

export const deletedSession = (effects: readonly string[]): boolean => effects.includes("session.deleted");
