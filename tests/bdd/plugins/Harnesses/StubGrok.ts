// A stand-in for `grok agent stdio`: an ACP agent over stdio (newline-delimited JSON-RPC 2.0). Offline; the harness runs it as
// `command`, so the harness's own arguments (`agent stdio`) arrive after the ones the row gives.
// Arguments: the text it answers with (default "grok says hi"), and modes:
//   tools  send a tool_call and a session/request_permission first; on allow_once run the tool ("file says hi" as the output, then
//          the answer), on reject_once end the turn `cancelled`
//   slow   send one chunk, then wait for the session/cancel notification and end the turn `cancelled`
//   crash  exit as soon as the prompt arrives
// `--version` prints a version. The methods and field names are those of agentclientprotocol.com (protocol version 1);
// authMethods offers `cached_token`, which is UNCONFIRMED for the real grok until its live gate (tests/live/GrokLive.test.ts).
const MODES = new Set(["tools", "slow", "crash", "agent", "stdio"]);
const argv = process.argv.slice(2);

if (argv.includes("--version")) {
  console.log("grok 0.1.0");
  process.exit(0);
}

const text = argv.find((arg) => !MODES.has(arg)) ?? "grok says hi";
const tools = argv.includes("tools");
const slow = argv.includes("slow");
const crash = argv.includes("crash");
const SESSION = "stub-grok-session";

const send = (message: Record<string, unknown>): void => {
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
};
const update = (body: Record<string, unknown>): void => send({ method: "session/update", params: { sessionId: SESSION, update: body } });
const chunk = (value: string): void => update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: value } });

let promptId: number | string | null = null;
let askId: number | string | null = null;
let nextId = 1000;

function endTurn(stopReason: string): void {
  send({ id: promptId, result: { stopReason } });
  promptId = null;
}

function handle(message: Record<string, unknown>): void {
  const { id, method } = message as { id?: number | string; method?: string };
  if (method === undefined) {
    // the answer to our session/request_permission
    if (id !== undefined && id === askId) {
      const outcome = ((message.result ?? {}) as { outcome?: { outcome?: string; optionId?: string } }).outcome;
      if (outcome?.outcome === "selected" && outcome.optionId === "allow") {
        update({ sessionUpdate: "tool_call_update", toolCallId: "call-1", status: "completed", content: [{ type: "content", content: { type: "text", text: "file says hi" } }] });
        chunk(text);
        endTurn("end_turn");
      } else {
        endTurn("cancelled");
      }
    }
    return;
  }
  switch (method) {
    case "initialize":
      send({ id, result: { protocolVersion: 1, agentCapabilities: { loadSession: false }, authMethods: [{ id: "cached_token", name: "Cached token" }] } });
      break;
    case "authenticate":
      send({ id, result: {} });
      break;
    case "session/new":
      send({ id, result: { sessionId: SESSION } });
      break;
    case "session/prompt":
      promptId = id ?? null;
      if (crash) {
        process.exit(3);
      }
      if (slow) {
        chunk("working");
      } else if (tools) {
        update({ sessionUpdate: "tool_call", toolCallId: "call-1", title: "Write notes.txt", kind: "edit", status: "pending", rawInput: { path: "notes.txt" } });
        askId = nextId++;
        send({
          id: askId,
          method: "session/request_permission",
          params: {
            sessionId: SESSION,
            toolCall: { toolCallId: "call-1", title: "Write notes.txt", kind: "edit", rawInput: { path: "notes.txt" } },
            options: [
              { optionId: "allow", name: "Allow", kind: "allow_once" },
              { optionId: "deny", name: "Reject", kind: "reject_once" },
            ],
          },
        });
      } else {
        chunk(text);
        endTurn("end_turn");
      }
      break;
    case "session/cancel":
      if (promptId !== null) {
        endTurn("cancelled");
      }
      break;
    default:
      if (id !== undefined) {
        send({ id, error: { code: -32601, message: `method not found: ${method}` } });
      }
  }
}

let buffer = "";
const decoder = new TextDecoder();
for await (const part of Bun.stdin.stream()) {
  buffer += decoder.decode(part, { stream: true });
  let newline = buffer.indexOf("\n");
  while (newline >= 0) {
    const line = buffer.slice(0, newline).trim();
    buffer = buffer.slice(newline + 1);
    if (line !== "") {
      handle(JSON.parse(line) as Record<string, unknown>);
    }
    newline = buffer.indexOf("\n");
  }
}
