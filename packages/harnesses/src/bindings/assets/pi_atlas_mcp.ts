// Pi has no MCP client and asks nothing before it runs a tool. This extension gives it both, against the endpoint of the
// agent that started it (agent-kit: agent/harness/cli/pi.py). It is static: what it serves and asks comes from the endpoint.
//
//   ATLAS_URL          the endpoint (MCP over HTTP: stateless, JSON replies)
//   ATLAS_TOKEN        its bearer token
//   ATLAS_ALLOW        comma-separated tools that run without asking
//   ATLAS_CALL_ID_KEY  the `_meta` field that tags a tool call with Pi's own tool-call id
//
// Every tool that is not in ATLAS_ALLOW is put to the endpoint's `ask_tool_approval` tool first, and is blocked on a
// "deny", on any failure, and when the endpoint has no such tool: the gate fails closed. The gate is installed before
// anything else can go wrong, so a tool list that cannot be read still leaves Pi gated.

const URL_ = process.env.ATLAS_URL as string;
const TOKEN = process.env.ATLAS_TOKEN as string;
const ALLOW = new Set((process.env.ATLAS_ALLOW ?? "").split(",").filter(Boolean));
const CALL_ID = process.env.ATLAS_CALL_ID_KEY ?? "pi/toolCallId";
const APPROVAL = "ask_tool_approval";

// An approval holds the response open while a person decides, and Node's fetch gives up after 300 s of silence: no timeout
// here (the host's own approval timeout decides). Without `undici` to say so, the default stands and a slow approval is denied.
let patient: any;
try {
  // @ts-ignore: `undici` is Pi's own optional dependency, not ours
  const { Agent } = await import("undici");
  patient = new Agent({ headersTimeout: 0, bodyTimeout: 0 });
} catch {
  patient = undefined;
}

async function rpc(method: string, params: any): Promise<any> {
  const res = await fetch(URL_, {
    ...(patient ? { dispatcher: patient } : {}),
    method: "POST",
    headers: {
      Authorization: "Bearer " + TOKEN,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  if (!res.ok) throw new Error("endpoint answered " + res.status);
  const body: any = await res.json();
  if (body.error) throw new Error(body.error.message);
  return body.result;
}

const text = (result: any) => (result.content ?? []).map((c: any) => c.text ?? "").join("\n");

export default async function (pi: any) {
  pi.on("tool_call", async (event: any) => {
    if (ALLOW.has(event.toolName)) return;
    try {
      const result = await rpc("tools/call", {
        name: APPROVAL,
        arguments: { tool_name: event.toolName, input: event.input, tool_use_id: event.toolCallId },
      });
      const verdict = JSON.parse(text(result));
      if (verdict.behavior === "allow") return;
      return { block: true, reason: verdict.message ?? "not approved" };
    } catch (e: any) {
      return { block: true, reason: "approval unavailable: " + e.message };
    }
  });

  const listed = await rpc("tools/list", {});
  for (const tool of listed.tools) {
    if (tool.name === APPROVAL) continue;
    pi.registerTool({
      name: tool.name,
      label: tool.name,
      description: tool.description ?? "",
      parameters: tool.inputSchema, // a JSON Schema: Pi's own schemas are the same thing
      async execute(toolCallId: string, params: any) {
        const result = await rpc("tools/call", {
          name: tool.name,
          arguments: params,
          _meta: { [CALL_ID]: toolCallId },
        });
        if (result.isError) throw new Error(text(result));
        return { content: [{ type: "text", text: text(result) }] };
      },
    });
  }
}
