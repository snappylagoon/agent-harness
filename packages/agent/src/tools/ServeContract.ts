import type { AiTool } from "@agent-harness/core/ToolDefinition";
import type { AiToolCompleted, AiToolFailed } from "./Contract";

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

export type ServeOptions = {
  readonly name: string;
  readonly tools: readonly AiTool[];
  readonly call: AiServedCall;
  readonly toolApproval?: AiToolApprovalHandler;
  readonly callIdKey?: string;
};

/** The CLI host consumes only the endpoint description and its owned cleanup. */
export interface IAiServedTools {
  readonly endpoint: {
    readonly url: string;
    readonly config: { mcpServers: Record<string, { type: "http"; url: string; headers: Record<string, string> }> };
  };
  stop(): Promise<void>;
}

/** Supplied by the host; authoring helpers never load the MCP server implementation. */
export type AiServeTools = (options: ServeOptions) => Promise<IAiServedTools>;
