
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { CATALOG_TOOLS } from "@agent-harness/core/Authoring";
import { AiToolAccess, AiToolSpecSchema } from "../../tools/Contract";
import { ASK_TOOL_APPROVAL } from "../../tools/ServeContract";
import type { AiServeTools, IAiServedTools } from "../../tools/ServeContract";
import type { AiAgentContext } from "../../records/Context";
import { SKILLS_TOOL } from "../../tools/BuiltinNames";
import { AiHost, READ_ONLY_BUILTINS, failedEnd } from "../Host";
import type { IAiToolNaming } from "../Host";
import type { IAiHarnessServices } from "../Services";

export const CALL_LOADED_TOOL_DESCRIPTION = "Call a tool opened with load_tools. Pass the tool name and its input object.";

export interface IAiCliNaming extends IAiToolNaming {
  readonly server: string;
  readonly callIdKey: string;
  readonly skillsBuiltin?: string | null;
}

export type AiHostPlan = {
  readonly config: string;
  readonly allowed: readonly string[];
  readonly approvalTool: string | null;
  readonly directory: string;
  readonly url: string;
  readonly token: string;
  readonly tools: readonly string[];
  readonly commandRules: readonly string[];
};

function tokenOf(served: IAiServedTools): string {
  const servers = served.endpoint.config.mcpServers;
  const first = Object.values(servers)[0];
  const header = first?.headers.Authorization ?? "";
  return header.startsWith("Bearer ") ? header.slice("Bearer ".length) : "";
}

export class AiCliHost extends AiHost {
  private readonly cli: IAiCliNaming;

  private readonly serveTools: AiServeTools | null;

  private served: IAiServedTools | null = null;

  private directory: string | null = null;

  constructor(
    naming: IAiCliNaming,
    step: IAiHarnessServices,
    builtins: readonly string[] = [],
    options: { allowed?: readonly string[]; context?: AiAgentContext | null } = {},
  ) {
    super(naming, step, builtins, options);
    const native = naming.skillsBuiltin ?? null;
    const context = options.context ?? null;
    if (!step.toolset.progressive && context !== null && (context.skills?.length ?? 0) > 0 && native !== null && this.builtins.includes(native)) {
      this.offeredTools.delete(SKILLS_TOOL);
      this.specs.delete(SKILLS_TOOL);
      this.asks.delete(SKILLS_TOOL);
    }
    if (step.toolset.progressive === true) {
      const relay = AiToolSpecSchema.parse({
        tool: {
          name: CATALOG_TOOLS.CallLoadedTool,
          description: CALL_LOADED_TOOL_DESCRIPTION,
          inputSchema: {
            type: "object",
            properties: { name: { type: "string" }, input: { type: "object" } },
            required: ["name", "input"],
          },
        },
        access: AiToolAccess.Read,
      });
      this.offeredTools.set(relay.tool.name, relay);
      this.specs.set(relay.tool.name, relay);
    }
    this.cli = naming;
    this.serveTools = step.serveTools ?? null;
  }

  get hasTools(): boolean {
    return this.offeredTools.size > 0;
  }

  offers(tool: string): boolean {
    return this.offeredTools.has(tool);
  }

  async open(): Promise<AiHostPlan> {
    if (this.serveTools === null) {
      throw new Error("CLI tool serving requires the host serveTools callback");
    }
    this.served = await this.serveTools({
      name: this.cli.server,
      tools: [...this.offeredTools.values()].map((spec) => spec.tool),
      call: (tool, args, toolUseId) => this.call(tool, args, toolUseId),
      ...(this.canDecide ? { toolApproval: (request) => this.approve(request) } : {}),
      callIdKey: this.cli.callIdKey,
    });
    try {
      const directory = await mkdtemp(join(tmpdir(), "agent-kit-cli-"));
      this.directory = directory;
      const config = join(directory, "mcp.json");
      await writeFile(config, JSON.stringify(this.served.endpoint.config), "utf-8");
      const allowed = [
        ...[...this.offeredTools.keys()].filter((n) => !this.asks.has(n)).map((n) => this.cli.cliTool(n)),
        ...this.builtins.filter((t) => !this.ruled.has(t) && (READ_ONLY_BUILTINS.has(t) || this.preallowed.has(t))),
      ];
      return {
        config,
        allowed,
        approvalTool: this.canDecide ? this.cli.cliTool(ASK_TOOL_APPROVAL) : null,
        directory,
        url: this.served.endpoint.url,
        token: tokenOf(this.served),
        tools: [...[...this.offeredTools.keys()].map((n) => this.cli.cliTool(n)), ...this.builtins],
        commandRules: this.screened.size > 0 ? this.commandRules : [],
      };
    } catch (error) {
      await this.aclose();
      throw error;
    }
  }

  async aclose(): Promise<void> {
    const directory = this.directory;
    this.directory = null;
    try {
      if (directory !== null) {
        await rm(directory, { recursive: true, force: true });
      }
    } finally {
      const served = this.served;
      this.served = null;
      if (served !== null) {
        await served.stop();
      }
    }
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.aclose();
  }
}

export { READ_ONLY_BUILTINS, failedEnd };
