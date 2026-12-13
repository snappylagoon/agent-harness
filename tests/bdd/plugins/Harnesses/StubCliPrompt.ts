// StubCli, and it keeps what it was given on stdin: `bun StubCliPrompt.ts <text> <file>` writes the prompt to <file>, then answers
// `text` in the shape a recorded `claude` turn has. For scenarios that ask what a CLI is told of the conversation.
import { writeFileSync } from "node:fs";

const text = process.argv[2] ?? "stub";
const file = process.argv[3] ?? "prompt.txt";
writeFileSync(file, await Bun.stdin.text());

const lines: Record<string, unknown>[] = [
  { type: "system", subtype: "init", session_id: "stub-session", model: "stub", claude_code_version: "2.1.0", permissionMode: "default" },
  { type: "assistant", message: { id: "m1", model: "stub", content: [{ type: "text", text }], usage: { input_tokens: 1, output_tokens: 1 } } },
  { type: "result", subtype: "success", is_error: false, result: text, num_turns: 1, total_cost_usd: 0, session_id: "stub-session" },
];
for (const line of lines) {
  console.log(JSON.stringify(line));
}
export {};
