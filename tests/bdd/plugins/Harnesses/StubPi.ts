// A stand-in for the `pi` CLI (`pi --mode json -p`): prints a recorded-shape event stream and reads the prompt from stdin.
// Arguments: the text it answers with; a delay in milliseconds before it answers; `tools` to make it call a tool first (its
// `read`, answered with the text "file says hi") and then answer. `--version` prints a version the binding was recorded against.
// Offline; the harness runs it as `command` instead of the real executable.
const argv = process.argv.slice(2);

if (argv.includes("--version")) {
  console.log("1.3.0");
  process.exit(0);
}

const text = argv[0] ?? "stub";
const delay = Number(argv[1] ?? 0);
const tools = argv[2] === "tools";

await Bun.stdin.text();
if (delay > 0) {
  await new Promise((done) => setTimeout(done, delay));
}

const USAGE = { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, cost: { total: 0 } };
const call = { type: "toolCall", id: "tc-1", name: "read", arguments: { path: "notes.txt" } };
const first = { role: "assistant", content: [call], model: "stub-model", usage: USAGE, stopReason: "toolUse", timestamp: 1 };
const last = { role: "assistant", content: [{ type: "text", text }], model: "stub-model", usage: USAGE, stopReason: "stop", timestamp: 2 };

const lines: Record<string, unknown>[] = [
  { type: "session", version: 3, id: "stub-pi-session", timestamp: "2026-01-01T00:00:00.000Z", cwd: "." },
  { type: "agent_start" },
  { type: "turn_start" },
];
if (tools) {
  lines.push(
    { type: "message_start", message: { ...first, content: [] } },
    { type: "message_update", assistantMessageEvent: { type: "toolcall_start", contentIndex: 0 }, message: { ...first, content: [{ ...call, arguments: {} }] } },
    { type: "message_end", message: first },
    { type: "tool_execution_start", toolCallId: "tc-1", toolName: "read", args: call.arguments },
    { type: "tool_execution_end", toolCallId: "tc-1", toolName: "read", result: { content: [{ type: "text", text: "file says hi" }] }, isError: false },
    { type: "turn_end" },
    { type: "turn_start" },
  );
}
lines.push(
  { type: "message_start", message: { ...last, content: [] } },
  { type: "message_update", assistantMessageEvent: { type: "text_delta", delta: text }, message: last },
  { type: "message_end", message: last },
  { type: "turn_end" },
  { type: "agent_end", messages: tools ? [first, last] : [last] },
);
for (const line of lines) {
  console.log(JSON.stringify(line));
}
export {};
