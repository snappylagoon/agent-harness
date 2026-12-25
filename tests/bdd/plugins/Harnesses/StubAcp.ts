
export interface AcpStubConfig {
  readonly name: string;
  readonly defaultText: string;
  readonly authMethods: readonly string[];
  readonly harnessArgs: readonly string[];
}

export async function runAcpStub(config: AcpStubConfig): Promise<void> {
  const modes = new Set(["tools", "hosted", "slow", "crash", "resume", "old", "echo-argv", ...config.harnessArgs]);
  const argv = process.argv.slice(2);

  if (argv.includes("--version")) {
    console.log(`${config.name} 0.1.0`);
    process.exit(0);
  }

  const text = argv.includes("echo-argv") ? argv.join(" ") : (argv.find((arg) => !modes.has(arg)) ?? config.defaultText);
  const tools = argv.includes("tools");
  const hosted = argv.includes("hosted");
  const slow = argv.includes("slow");
  const crash = argv.includes("crash");
  const canLoad = argv.includes("resume");
  const old = argv.includes("old");
  let session = `stub-${config.name}-session`;
  let loaded = false;

  const send = (message: Record<string, unknown>): void => {
    process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  };
  const update = (body: Record<string, unknown>): void => send({ method: "session/update", params: { sessionId: session, update: body } });
  const chunk = (value: string): void => update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: value } });
  const answer = (): string => (loaded ? `resumed ${session}` : text);

  let promptId: number | string | null = null;
  let askId: number | string | null = null;
  let nextId = 1000;

  const endTurn = (stopReason: string): void => {
    send({ id: promptId, result: { stopReason } });
    promptId = null;
  };

  const handle = (message: Record<string, unknown>): void => {
    const { id, method } = message as { id?: number | string; method?: string };
    if (method === undefined) {
      if (id !== undefined && id === askId) {
        const outcome = ((message.result ?? {}) as { outcome?: { outcome?: string; optionId?: string } }).outcome;
        if (outcome?.outcome === "selected" && outcome.optionId === "allow") {
          update({ sessionUpdate: "tool_call_update", toolCallId: "call-1", status: "completed", content: [{ type: "content", content: { type: "text", text: "file says hi" } }] });
          chunk(answer());
          endTurn("end_turn");
        } else {
          endTurn("cancelled");
        }
      }
      return;
    }
    switch (method) {
      case "initialize":
        send({
          id,
          result: {
            protocolVersion: 1,
            agentCapabilities: { loadSession: canLoad },
            authMethods: config.authMethods.map((methodId) => ({ id: methodId, name: methodId })),
            agentInfo: { name: config.name, version: old ? "0.0.1" : "0.1.0" },
          },
        });
        break;
      case "authenticate":
        send({ id, result: {} });
        break;
      case "session/new":
        send({ id, result: { sessionId: session } });
        break;
      case "session/load":
        session = String(((message.params ?? {}) as { sessionId?: string }).sessionId ?? session);
        loaded = true;
        send({ id, result: {} });
        break;
      case "session/prompt":
        promptId = id ?? null;
        if (crash) {
          process.exit(3);
        }
        if (slow) {
          chunk("working");
        } else if (hosted) {
          const toolCall = {
            toolCallId: "call-1",
            title: "MCP tool",
            kind: "execute",
            rawInput: { ServerName: "agha", ToolName: "bash", Arguments: { command: "write fixture.txt" } },
          };
          update({ sessionUpdate: "tool_call", ...toolCall, status: "pending" });
          askId = nextId++;
          send({
            id: askId,
            method: "session/request_permission",
            params: {
              sessionId: session,
              toolCall,
              options: [
                { optionId: "allow", name: "Allow", kind: "allow_once" },
                { optionId: "deny", name: "Reject", kind: "reject_once" },
              ],
            },
          });
        } else if (tools) {
          update({ sessionUpdate: "tool_call", toolCallId: "call-1", title: "Write notes.txt", kind: "edit", status: "pending", rawInput: { path: "notes.txt" } });
          askId = nextId++;
          send({
            id: askId,
            method: "session/request_permission",
            params: {
              sessionId: session,
              toolCall: { toolCallId: "call-1", title: "Write notes.txt", kind: "edit", rawInput: { path: "notes.txt" } },
              options: [
                { optionId: "allow", name: "Allow", kind: "allow_once" },
                { optionId: "deny", name: "Reject", kind: "reject_once" },
              ],
            },
          });
        } else {
          chunk(answer());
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
  };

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
}
