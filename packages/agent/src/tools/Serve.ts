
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

export type AiToolApprovalRequest = {
  readonly toolName: string;
  readonly input: Readonly<Record<string, unknown>>;
  readonly toolUseId: string;
};

export type AiToolApprovalVerdict = {
  readonly allow: boolean;
  readonly message?: string;
};

export type AiServedCall = (
  tool: string,
  args: Record<string, unknown>,
  toolUseId: string | null,
) => Promise<AiToolCompleted | AiToolFailed>;
export type AiToolApprovalHandler = (request: AiToolApprovalRequest) => Promise<AiToolApprovalVerdict>;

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

  toolName(tool: string): string {
    return mcpToolName(this.name, tool);
  }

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

export class AiServedTools {
  constructor(
    readonly endpoint: AiToolEndpoint,
    private readonly server: ReturnType<typeof Bun.serve>,
  ) {}

  async stop(): Promise<void> {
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

export async function startServing(options: ServeOptions): Promise<AiServedTools> {
  const known = new Map(options.tools.map((tool) => [tool.name, tool] as const));
  const token = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
  const server = Bun.serve({
    hostname: "127.0.0.1",
    idleTimeout: 255,
    port: 0,
    async fetch(request: Request): Promise<Response> {
      if (!authorised(request, token)) {
        return plain(401, "unauthorized");
      }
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
