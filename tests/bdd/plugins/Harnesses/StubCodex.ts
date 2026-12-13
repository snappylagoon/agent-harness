// A stand-in for the `codex` CLI (`codex exec --json`): prints a recorded-shape JSONL stream and reads the prompt from stdin.
// Arguments: the text it answers with; a delay in milliseconds before it answers; `tools` to make it run a shell command first
// (`command_execution`, answered "file says hi") and then answer. `--version` prints a version the binding was recorded against.
// Shapes are those of codex-cli 0.161.0 (thread.started, turn.started, item.started/completed, turn.completed with usage).
// Offline; the harness runs it as `command` instead of the real executable.
const argv = process.argv.slice(2);

if (argv.includes("--version")) {
  console.log("codex-cli 0.161.0");
  process.exit(0);
}

const text = argv[0] ?? "stub";
const delay = Number(argv[1] ?? 0);
const tools = argv[2] === "tools";

await Bun.stdin.text();
if (delay > 0) {
  await new Promise((done) => setTimeout(done, delay));
}

const lines: Record<string, unknown>[] = [{ type: "thread.started", thread_id: "stub-codex-thread" }, { type: "turn.started" }];
if (tools) {
  const command = { id: "item_1", type: "command_execution", command: "cat notes.txt", aggregated_output: "", exit_code: null, status: "in_progress" };
  lines.push(
    { type: "item.completed", item: { id: "item_0", type: "reasoning", text: "I will read the notes" } },
    { type: "item.started", item: command },
    { type: "item.completed", item: { ...command, aggregated_output: "file says hi", exit_code: 0, status: "completed" } },
  );
}
lines.push(
  { type: "item.completed", item: { id: "item_2", type: "agent_message", text } },
  { type: "turn.completed", usage: { input_tokens: 24, cached_input_tokens: 8, cache_write_input_tokens: 0, output_tokens: 5, reasoning_output_tokens: 0 } },
);
for (const line of lines) {
  console.log(JSON.stringify(line));
}
export {};
