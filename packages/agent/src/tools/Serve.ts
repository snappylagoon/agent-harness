/**
 * Serving tools to a program that is not ours: a local MCP endpoint over our own tool runtime.
 *
 * A coding CLI runs its own loop and speaks MCP, so the way our tools reach it is an MCP server, and the way it asks a
 * person before a risky call is the MCP tool it names as its permission prompt tool (here `ask_tool_approval`).
 * `startServing` starts both on `127.0.0.1`, on a port the system picks, behind a per-run bearer token, inside the
 * caller's own process: a tool call runs through the caller's runtime with its policy, timeouts and records, and a tool
 * approval is answered by the caller's hold.
 *
 * - **The tools are exactly the ones given.** Nothing else is listed or callable.
 * - **A reply is one text block**, never wrapped: a tool's output as it is, and a failure as `aiToolErrorForModel(...)`
 *   with the MCP error flag set, so the model reads it like any failed call.
 * - **`callIdKey`** names the `_meta` field a CLI tags each tool call with (Claude Code: `claudecode/toolUseId`), so a
 *   served call knows which of the CLI's own calls it is.
 * - **`ask_tool_approval`**, the permission prompt tool, takes `tool_name`, `input` and `tool_use_id`, and replies with
 *   the JSON the CLI expects (`allow` with the input it may run, or `deny` with a message). It exists only when a handler
 *   was given.
 * - **POST only.** The endpoint pushes nothing, so a request to open a stream (GET) or end a session (DELETE) is
 *   answered 405, which the protocol allows. It is stateless: each request is served by a server of its own.
 * - **The token is the only way in.** A request without it is refused before any tool is reached, and the endpoint
 *   closes with `stop()`.
 */

import { timingSafeEqual } from "node:crypto";

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";

import type { AiTool } from "@agent-harness/core/ToolDefinition";
import type { AiToolCompleted, AiToolFailed } from "./Contract";
import { aiToolErrorForModel } from "./Contract";
import { mcpToolName } from "@agent-harness/core/McpNames";

export const ASK_TOOL_APPROVAL = "ask_tool_approval";

/** What a CLI asks before it runs a tool: which, with exactly what input, as which of its own calls. */
export type AiToolApprovalRequest = {
  readonly toolName: string;
  readonly input: Readonly<Record<string, unknown>>;
  readonly toolUseId: string;
};

export type AiToolApprovalVerdict = {
  readonly allow: boolean;
  /** What the model reads when the answer is no. */
  readonly message?: string;
};

/** Tool, arguments, and the id of the CLI's own call when it says (a CLI tags each MCP call with it). */
export type AiServedCall = (
  tool: string,
  args: Record<string, unknown>,
  toolUseId: string | null,
) => Promise<AiToolCompleted | AiToolFailed>;
export type AiToolApprovalHandler = (request: AiToolApprovalRequest) => Promise<AiToolApprovalVerdict>;

/** Where the endpoint is, and what it takes to use it. `config` is the MCP configuration a CLI is started with. */
export class AiToolEndpoint {
  constructor(
    readonly name: string,
    readonly url: string,
    private readonly token: string,
  ) {}

  get config(): { mcpServers: Record<string, { type: "http"; url: string; headers: Record<string, string> }> } {
    return {
      mcpServers: {
        [this.name]: { type: "http", url: this.url, headers: { Authorization: `Bearer ${this.token}` } },
      },
    };
  }

  /** What a CLI calls one of these tools: `mcp__<server>__<tool>`. */
  toolName(tool: string): string {
    return mcpToolName(this.name, tool);
  }

  /** The token is a secret: never in a log line, an exception or a test diff. */
  toString(): string {
    return `AiToolEndpoint(${this.name}, ${this.url})`;
  }

  toJSON(): { name: string; url: string } {
    return { name: this.name, url: this.url };
  }
}

export type ServeOptions = {
  readonly name: string;
  readonly tools: readonly AiTool[];
  readonly call: AiServedCall;
  readonly toolApproval?: AiToolApprovalHandler;
  readonly callIdKey?: string;
};

/** A running endpoint, started and stopped from anywhere. */
export class AiServedTools {
  constructor(
    readonly endpoint: AiToolEndpoint,
    private readonly server: ReturnType<typeof Bun.serve>,
  ) {}

  async stop(): Promise<void> {
    // a prompt still open when the turn ends must not hold the turn's teardown
    await this.server.stop(true);
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.stop();
  }
}

function text(value: string, error: boolean = false): CallToolResult {
  return { content: [{ type: "text", text: value }], isError: error };
}

function plain(status: number, body: string, headers: Record<string, string> = {}): Response {
  return new Response(body, { status, headers: { "content-type": "text/plain", ...headers } });
}

function authorised(request: Request, token: string): boolean {
  const expected = Buffer.from(`Bearer ${token}`);
  const given = Buffer.from(request.headers.get("authorization") ?? "");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

function approvalTool(): Tool {
  return {
    name: ASK_TOOL_APPROVAL,
    description: "Decides whether a tool may run.",
    inputSchema: {
      type: "object",
      properties: { tool_name: { type: "string" }, input: { type: "object" }, tool_use_id: { type: "string" } },
      required: ["tool_name", "input"],
    },
  };
}

/** One MCP server over the given tools: built for each request, so the endpoint holds no session. */
function buildServer(options: ServeOptions, known: ReadonlyMap<string, AiTool>): Server {
  const server = new Server({ name: options.name, version: "0.1.0" }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const listed: Tool[] = [...known.values()].map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema as Tool["inputSchema"],
    }));
    if (options.toolApproval !== undefined) {
      listed.push(approvalTool());
    }
    return { tools: listed };
  });
  server.setRequestHandler(CallToolRequestSchema, async (request): Promise<CallToolResult> => {
    const tool = request.params.name;
    const args = (request.params.arguments ?? {}) as Record<string, unknown>;
    try {
      if (options.toolApproval !== undefined && tool === ASK_TOOL_APPROVAL) {
        const input = (args.input ?? {}) as Record<string, unknown>;
        const verdict = await options.toolApproval({
          toolName: String(args.tool_name ?? ""),
          input: { ...input },
          toolUseId: String(args.tool_use_id ?? ""),
        });
        const reply = verdict.allow
          ? { behavior: "allow", updatedInput: { ...input } }
          : { behavior: "deny", message: verdict.message || "not allowed" };
        return text(JSON.stringify(reply));
      }
      if (!known.has(tool)) {
        return text(`no such tool: ${tool}`, true);
      }
      const tagged = options.callIdKey === undefined ? undefined : request.params._meta?.[options.callIdKey];
      const outcome = await options.call(tool, args, tagged ? String(tagged) : null);
      return outcome.kind === "completed" ? text(outcome.output) : text(aiToolErrorForModel(outcome.error), true);
    } catch (error) {
      return text(error instanceof Error ? error.message : String(error), true);
    }
  });
  return server;
}

/** Serve `tools` (called through `call`) and, with `toolApproval`, the tool that asks a person before a call runs, until `stop()`. */
export async function startServing(options: ServeOptions): Promise<AiServedTools> {
  const known = new Map(options.tools.map((tool) => [tool.name, tool] as const));
  const token = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
  const server = Bun.serve({
    hostname: "127.0.0.1",
    // a search tool that waits on an embedding model (or any slow tool) must not be cut at Bun's default of 10 s with no byte sent
    idleTimeout: 255,
    port: 0,
    async fetch(request: Request): Promise<Response> {
      if (!authorised(request, token)) {
        return plain(401, "unauthorized");
      }
      // nothing to push to a client, so no stream to hold open: the spec allows a 405
      if (request.method !== "POST") {
        return plain(405, "POST only", { allow: "POST" });
      }
      const mcp = buildServer(options, known);
      const transport = new WebStandardStreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      await mcp.connect(transport);
      try {
        return await transport.handleRequest(request);
      } finally {
        await mcp.close().catch(() => undefined);
      }
    },
  });
  const endpoint = new AiToolEndpoint(options.name, `http://127.0.0.1:${server.port}/mcp`, token);
  return new AiServedTools(endpoint, server);
}
