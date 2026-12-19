import { TEST_CHAT_MESSAGES_COMMAND } from "@agent-harness/core/Commands";
import type { MethodResult } from "@agent-harness/client-sdk";
import { isAgentError } from "@agent-harness/client-sdk";

import { assertNever } from "@agent-harness/client-sdk";
import { reasonText } from "./PickerEntries";
import type { CommandItem } from "./PickerEntries";

// What running a command means, pure (the hook is `useRunCommand`): is this message a command line, what an answer of `commands.run` asks the
// app to do, what each refusal asks, and which cached lists an action made stale. Each is a discriminated union with an exhaustive switch.

export type RunResult = MethodResult<"commands.run">;

// ── the line ─────────────────────────────────────────────────────────────────────

/** `/name rest`: the name is lower case letters, digits, `-` and `_`, joined by `:` (the engine's rule). `/etc/hosts` is not a command line. */
const LINE = /^\/([a-z0-9_-]+(?::[a-z0-9_-]+)*)(?:\s+([\s\S]*))?$/;

export type CommandLine = { readonly name: string; readonly arguments: string };

export function parseCommandLine(text: string): CommandLine | null {
  const found = LINE.exec(text.trim());
  return found === null ? null : { name: found[1]!, arguments: (found[2] ?? "").trim() };
}

/** The list's command that a name means: the one in force (not shadowed, not colliding), when the list has it. */
export function findCommand(items: readonly CommandItem[], name: string): CommandItem | null {
  return items.find((item) => item.name === name && item.standing === "active") ?? items.find((item) => item.name === name) ?? null;
}

/**
 * What Enter does with a message: `Run` when it is a command line and nothing is attached (a message with files goes as a message, and the engine's
 * gate expands a prompt command in it), else `Send`. The local rendering preview works before session creation; other commands without a session go through the engine's message gate.
 */
export const LineKind = { Send: "send", Run: "run", Preview: "preview" } as const;
export type LineDecision = { readonly kind: typeof LineKind.Send } | { readonly kind: typeof LineKind.Run | typeof LineKind.Preview; readonly line: CommandLine };

export function decideLine(text: string, context: { readonly hasSession: boolean; readonly hasFiles: boolean }): LineDecision {
  const line = parseCommandLine(text);
  if (line?.name === TEST_CHAT_MESSAGES_COMMAND) return { kind: LineKind.Preview, line };
  if (!context.hasSession || context.hasFiles) {
    return { kind: LineKind.Send };
  }
  return line === null ? { kind: LineKind.Send } : { kind: LineKind.Run, line };
}

// ── an answer ────────────────────────────────────────────────────────────────────

/** What the app owes a command's answer: a prompt is a send (the turn to watch, or queued); an action is a message to say; a client command is an act. */
export const OutcomeKind = { Started: "started", Notice: "notice", Client: "client" } as const;
export type Outcome =
  | { readonly kind: typeof OutcomeKind.Started; readonly turn: Extract<RunResult, { kind: "prompt" }>["turn"]; readonly text: string; readonly queued: boolean }
  | { readonly kind: typeof OutcomeKind.Notice; readonly ok: boolean; readonly message: string; readonly effects: readonly string[] }
  | { readonly kind: typeof OutcomeKind.Client; readonly action: string; readonly arguments: Readonly<Record<string, unknown>> };

/** A prompt command sent its expansion: the turn to watch, or none when it was queued. */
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

// ── a refusal ────────────────────────────────────────────────────────────────────

export const FailureKind = {
  /** Ask first (`confirm`), then run again with `confirmed`. */
  Confirm: "confirm",
  /** Not a command after all: send the text as typed, after saying so when the engine had a suggestion. */
  SendAsTyped: "sendAsTyped",
  /** The arguments are wrong: the usage under the box, and the draft stays. */
  Usage: "usage",
  /** Off, or not allowed: say why, and the draft stays. */
  Refused: "refused",
  /** Anything else (a network failure, a full queue): the error toast, and the draft stays. */
  Failed: "failed",
} as const;
export type Failure =
  | { readonly kind: typeof FailureKind.Confirm }
  | { readonly kind: typeof FailureKind.SendAsTyped; readonly notice: string | null }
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
      return { kind: FailureKind.SendAsTyped, notice: suggestions.length === 0 ? null : `Unknown command /${line.name}. Did you mean ${suggestions.map((name) => `/${name}`).join(", ")}?` };
    }
    case "command_not_expandable":
      return { kind: FailureKind.SendAsTyped, notice: null };
    case "command_invalid_arguments":
      return { kind: FailureKind.Usage, hint: typeof details["hint"] === "string" ? details["hint"] : "", message: error.message };
    case "command_disabled": {
      const reason = details["reason"];
      return { kind: FailureKind.Refused, message: `/${line.name} is off: ${isReason(reason) ? reasonText(reason) : error.message}` };
    }
    case "command_forbidden":
      return { kind: FailureKind.Refused, message: `You are not allowed to run /${line.name} here.` };
    default:
      return { kind: FailureKind.Failed, error };
  }
}

/** The words under the box for wrong arguments: the usage, then what is wrong. */
export const usageText = (line: CommandLine, failure: Extract<Failure, { kind: typeof FailureKind.Usage }>): string => `Usage: /${line.name}${failure.hint === "" ? "" : ` ${failure.hint}`}. ${failure.message}`;

// ── what an action touched ───────────────────────────────────────────────────────

/** The cached lists an action's effects (`session.title`, `memory.added` ...) made stale, by the first part of the effect. */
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

/** What to refresh after the effects; an effect the app does not know refreshes the sessions (the safe default). */
export function staleOf(effects: readonly string[]): readonly Stale[] {
  const scopes = new Set<Stale>();
  for (const effect of effects) {
    for (const scope of EFFECT_SCOPES[effect.split(".")[0] ?? ""] ?? [Stale.Sessions]) {
      scopes.add(scope);
    }
  }
  return [...scopes];
}

/** The action deleted the session being shown: the chat has nothing left to show. */
export const deletedSession = (effects: readonly string[]): boolean => effects.includes("session.deleted");
