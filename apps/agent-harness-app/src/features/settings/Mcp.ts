import type { MethodResult } from "@agent-harness/client-sdk";


export type McpServer = MethodResult<"mcp.servers.list">["items"][number];

export type McpTone = "ok" | "bad" | "busy" | "idle";

export const STATUS: Readonly<Record<McpServer["status"], { readonly label: string; readonly tone: McpTone }>> = {
  connected: { label: "Connected", tone: "ok" },
  failed: { label: "Failed", tone: "bad" },
  connecting: { label: "Connecting", tone: "busy" },
  idle: { label: "Not connected", tone: "idle" },
  disabled: { label: "Disconnected", tone: "idle" },
};

export function originLabel(origin: string): string {
  if (origin === "config") {
    return "Plugins file";
  }
  if (origin === "user") {
    return "Added here";
  }
  return origin.startsWith("bundle:") ? `Plugin ${origin.slice("bundle:".length)}` : origin;
}

export const actionOf = (server: McpServer): "connect" | "disconnect" => (server.status === "connected" || server.status === "connecting" ? "disconnect" : "connect");

export const canRemove = (server: McpServer): boolean => server.origin === "user";

export const readOnlyTools = (server: McpServer): number => server.tools.filter((tool) => tool.access === "read").length;

export type ConnectForm = { readonly id: string; readonly url: string; readonly tokenEnv: string };

const ID = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function connectProblems(form: ConnectForm): readonly string[] {
  const problems: string[] = [];
  if (!ID.test(form.id.trim())) {
    problems.push("The name is lowercase words joined by hyphens, like docs or issue-tracker.");
  }
  try {
    const url = new URL(form.url.trim());
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      problems.push("The address starts with https:// (or http:// for this machine).");
    } else if (url.username !== "" || url.password !== "") {
      problems.push("The address carries no user or password: a token goes in the token field.");
    }
  } catch {
    problems.push("Give the address of the server, like https://mcp.example.com/mcp.");
  }
  if (form.tokenEnv.trim() !== "" && !ENV_NAME.test(form.tokenEnv.trim())) {
    problems.push("The token field is the name of an environment variable on the engine's machine (GITHUB_TOKEN), never the token itself.");
  }
  return problems;
}

export function headersOf(tokenEnv: string): Readonly<Record<string, string>> | undefined {
  const name = tokenEnv.trim();
  return name === "" ? undefined : { Authorization: `Bearer secret:env:${name}` };
}

export const LOADING: Readonly<Record<McpServer["loading"], { readonly label: string; readonly hint: string }>> = {
  always: { label: "Always send", hint: "Its tools are in every request." },
  on_demand: { label: "Load on demand", hint: "The model loads its tools when it needs them." },
};

export const otherLoading = (loading: McpServer["loading"]): McpServer["loading"] => (loading === "always" ? "on_demand" : "always");
