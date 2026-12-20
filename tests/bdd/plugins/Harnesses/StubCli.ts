const first = process.argv[2] ?? "stub";
const text = first.startsWith("env:")
  ? first
      .slice(4)
      .split(",")
      .map((name) => `${name}=${process.env[name] === undefined ? "absent" : "present"}`)
      .join(",")
  : first;
const delay = Number(process.argv[3] ?? 0);
const tools = process.argv[4] === "tools";

await Bun.stdin.text();
if (delay > 0) {
  await new Promise((done) => setTimeout(done, delay));
}

const lines: Record<string, unknown>[] = [
  { type: "system", subtype: "init", session_id: "stub-session", model: "stub", claude_code_version: "2.1.0", permissionMode: "default" },
];
if (tools) {
  lines.push(
    {
      type: "assistant",
      message: { id: "m0", model: "stub", content: [{ type: "tool_use", id: "toolu_1", name: "Read", input: { file_path: "notes.txt" } }], stop_reason: "tool_use", usage: { input_tokens: 3, output_tokens: 2 } },
    },
    { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "file says hi" }] } },
  );
}
lines.push(
  { type: "assistant", message: { id: "m1", model: "stub", content: [{ type: "text", text }], usage: { input_tokens: 1, output_tokens: 1 } } },
  { type: "result", subtype: "success", is_error: false, result: text, num_turns: tools ? 2 : 1, total_cost_usd: 0, session_id: "stub-session" },
);
for (const line of lines) {
  console.log(JSON.stringify(line));
}
export {};
