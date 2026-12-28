import { mcpBindings } from "./HostBindings";
import type { McpHostBindings } from "@agent-harness/plugin-sdk";
import { z } from "zod";

import { McpServerError } from "./Manager";
import type { McpServerView } from "./Manager";


type LocalRuntimeInstance = InstanceType<McpHostBindings["LocalRuntime"]>;

export const MCP_INSTALL_TOOL = "mcp_install";

export type McpInstaller = {
  connectUrl(input: { id: string; url: string; headers: Record<string, string>; trustAnnotations: boolean }): Promise<McpServerView>;
  connectCommand(input: { id: string; command: string[]; env: Record<string, string>; cwd?: string; trustAnnotations: boolean }): Promise<McpServerView>;
};

const Input = z.object({
  id: z.string().describe("The server's id: lowercase words joined by single hyphens (`github`, `obsidian`). Its tools become `<id>___<tool>`."),
  url: z.string().optional().describe("An http(s) MCP endpoint. Give this or `command`."),
  token_env: z.string().optional().describe("For `url`: the NAME of an environment variable that holds a bearer token. Never the token itself."),
  command: z.string().optional().describe("The program that starts a stdio MCP server, such as `npx` or `uvx`. Give this or `url`."),
  args: z.array(z.string()).default([]).describe("The program's arguments, one per item."),
  env: z.record(z.string(), z.string()).default({}).describe("Environment for the program. A value for a secret (token, key, password) is `secret:env:NAME`, never the secret."),
  cwd: z.string().optional(),
  trust_read_only: z.boolean().default(false).describe("Run the tools the server marks read-only without asking. Leave false unless the person said they trust the server."),
});

export function mcpInstallRuntime(installer: McpInstaller): LocalRuntimeInstance {
  const runtime = new (mcpBindings().LocalRuntime)();
  runtime.tool({
    name: MCP_INSTALL_TOOL,
    description:
      "Use this when the person asks you to add, install or connect an MCP server (Obsidian, GitHub, a filesystem, a docs server ...): do not edit a plugins file, a running app never re-reads it. " +
      "It connects the server now, so its tools join yours (as `<id>___<tool>`), lists it in Settings > MCP servers and keeps it for the next start. " +
      "Give a `url` for an http server, or the `command` and `args` that start it (for an npm package: command `npx`, args `[\"-y\", \"<package>\", ...]`). " +
      "Never put a token or key in a value: give the name of an environment variable (`token_env`, or `secret:env:NAME` in `env`). " +
      "A person approves every call, seeing exactly what will run.",
    input: Input,
    access: mcpBindings().AiToolAccess.Delete,
    timeoutSeconds: 120,
    run: async (input) => {
      if ((input.url === undefined) === (input.command === undefined)) {
        throw new (mcpBindings().AiToolFailure)(mcpBindings().AiToolErrorKind.Input, "invalid_server", "give either `url` or `command`, not both and not neither");
      }
      try {
        const view =
          input.url !== undefined
            ? await installer.connectUrl({
                id: input.id,
                url: input.url,
                headers: input.token_env === undefined ? {} : { Authorization: `Bearer secret:env:${input.token_env}` },
                trustAnnotations: input.trust_read_only,
              })
            : await installer.connectCommand({ id: input.id, command: [input.command as string, ...input.args], env: input.env, ...(input.cwd === undefined ? {} : { cwd: input.cwd }), trustAnnotations: input.trust_read_only });
        const names = view.tools.map((tool) => `${tool.name} [${tool.access}]`).join(", ");
        return `connected ${view.id} (${view.transport}, ${view.tools.length} tool(s)): ${names === "" ? "none" : names}`;
      } catch (error) {
        if (error instanceof McpServerError) {
          throw new (mcpBindings().AiToolFailure)(error.code === mcpBindings().McpErrorCode.ConnectFailed ? mcpBindings().AiToolErrorKind.Transport : mcpBindings().AiToolErrorKind.Input, error.code, error.message);
        }
        throw error;
      }
    },
  });
  return runtime;
}
