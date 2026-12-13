import type { MethodResult } from "@agent-harness/client-sdk";

// The logic of the MCP servers tab of the settings screen (docs/MCP.md): how a server's state reads, what a person may do to it, and the checks
// of the connect form before anything is sent. Pure, so the screen only draws it and the tests prove it without a DOM.

export type McpServer = MethodResult<"mcp.servers.list">["items"][number];

export type McpTone = "ok" | "bad" | "busy" | "idle";

/** The words and the colour of a state: connected is good, failed is bad, connecting is work in progress, the rest is at rest. */
export const STATUS: Readonly<Record<McpServer["status"], { readonly label: string; readonly tone: McpTone }>> = {
  connected: { label: "Connected", tone: "ok" },
  failed: { label: "Failed", tone: "bad" },
  connecting: { label: "Connecting", tone: "busy" },
  idle: { label: "Not connected", tone: "idle" },
  disabled: { label: "Disconnected", tone: "idle" },
};

/** Where a server was declared, in a person's words. */
export function originLabel(origin: string): string {
  if (origin === "config") {
    return "Plugins file";
  }
  if (origin === "user") {
    return "Added here";
  }
  return origin.startsWith("bundle:") ? `Plugin ${origin.slice("bundle:".length)}` : origin;
}

/** What the row's main button does: a connected or connecting server is disconnected, any other is connected. */
export const actionOf = (server: McpServer): "connect" | "disconnect" => (server.status === "connected" || server.status === "connecting" ? "disconnect" : "connect");

/** Only a server a person added here is theirs to remove; the others are declared elsewhere (the plugins file, a plugin). */
export const canRemove = (server: McpServer): boolean => server.origin === "user";

/** How many of a server's tools run without asking: the ones it says are read-only and that are trusted. */
export const readOnlyTools = (server: McpServer): number => server.tools.filter((tool) => tool.access === "read").length;

export type ConnectForm = { readonly id: string; readonly url: string; readonly tokenEnv: string };

const ID = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** What is wrong with the connect form, in words; empty when it can be sent. */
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

/** The headers a connect sends: the token is named, never carried (`secret:env:NAME` is resolved by the engine when it connects). */
export function headersOf(tokenEnv: string): Readonly<Record<string, string>> | undefined {
  const name = tokenEnv.trim();
  return name === "" ? undefined : { Authorization: `Bearer secret:env:${name}` };
}

/** How a server's tools reach the model, in a person's words: the setting and what it costs. */
export const LOADING: Readonly<Record<McpServer["loading"], { readonly label: string; readonly hint: string }>> = {
  always: { label: "Always send", hint: "Its tools are in every request." },
  on_demand: { label: "Load on demand", hint: "The model loads its tools when it needs them." },
};

/** The setting the toggle changes to: always becomes on demand and the other way round. */
export const otherLoading = (loading: McpServer["loading"]): McpServer["loading"] => (loading === "always" ? "on_demand" : "always");
