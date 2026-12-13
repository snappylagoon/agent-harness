import { readFileSync } from "node:fs";

import { denied, refusal } from "./Commands";

/**
 * The command rules as a coding CLI's own pre-tool hook (`bun packages/agent/src/tools/CommandsHook.ts <rules.json>`).
 *
 * Claude Code runs a command it reads as read-only (a plain `echo`, `ls`, `cat`) without asking for permission, even when
 * `Bash` is not pre-allowed, so the host's approval route never sees it. Its PreToolUse hooks run before that judgement,
 * for every call: this one reads the call from stdin (`tool_name`, `tool_input.command`), and refuses one a rule names
 * with the same matcher and message as everywhere else (`denied`, `refusal`): exit 2 blocks the call and hands the model
 * stderr. Anything else exits 0 and goes on to the CLI's own permission flow (the host's route).
 *
 * It fails closed: a call it cannot read, or rules it cannot load, is blocked, never let through.
 */
/** The CLIs' shell tools and the input field that holds the command. */
export const SHELLS: Readonly<Record<string, string>> = { Bash: "command", bash: "command" };
export const EXIT_ALLOW = 0;
export const EXIT_BLOCK = 2;

/** The hook's answer to one call: the exit code, and what the model is told when it is blocked. */
export function decide(call: Record<string, unknown>, rules: readonly string[]): { code: number; message: string } {
  const field = SHELLS[String(call.tool_name ?? "")];
  if (field === undefined) {
    return { code: EXIT_ALLOW, message: "" };
  }
  const input = (call.tool_input ?? {}) as Record<string, unknown>;
  const command = String(input[field] ?? "");
  const rule = denied(command, rules);
  if (rule !== null) {
    return { code: EXIT_BLOCK, message: refusal(rule) };
  }
  return { code: EXIT_ALLOW, message: "" };
}

/** Run the hook for `args` (the rules file) and the text read from stdin; what to print to stderr, and the exit code. */
export function runHook(args: readonly string[], stdin: string): { code: number; stderr: string } {
  let rules: string[];
  let call: Record<string, unknown>;
  try {
    const file = args[0];
    if (file === undefined) {
      throw new TypeError("no rules file");
    }
    rules = (JSON.parse(readFileSync(file, "utf-8")) as unknown[]).map(String);
    call = JSON.parse(stdin || "{}") as Record<string, unknown>;
  } catch (error) {
    const name = error instanceof Error ? error.name : "Error";
    return {
      code: EXIT_BLOCK,
      stderr: `The platform's command rules could not be checked (${name}): not run.`,
    };
  }
  const { code, message } = decide(call, rules);
  return { code, stderr: message };
}

if (import.meta.main) {
  const outcome = runHook(process.argv.slice(2), await Bun.stdin.text());
  if (outcome.stderr) {
    console.error(outcome.stderr);
  }
  process.exit(outcome.code);
}
