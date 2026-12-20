import { readFileSync } from "node:fs";

import { denied, refusal } from "./Commands";

export const SHELLS: Readonly<Record<string, string>> = { Bash: "command", bash: "command" };
export const EXIT_ALLOW = 0;
export const EXIT_BLOCK = 2;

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
