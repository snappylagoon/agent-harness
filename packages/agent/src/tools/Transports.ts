/**
 * How a session with an MCP server is opened: the one thing that differs between a compose container, an engineer's
 * `npx` server and a test.
 *
 * Every transport is `open(onToolsChanged)`: it connects and initialises an SDK `Client` and returns it with a `close`.
 * `McpRuntime` holds one open for a run and reuses it for every call.
 *
 * | Transport | Opens | For |
 * |---|---|---|
 * | `http(url, { headers, fetch })` | the SDK's streamable HTTP client | Context Lake, a compose container |
 * | `stdio(command, { env, cwd })` | a subprocess speaking JSON-RPC on stdin and stdout | `npx`, `uvx` and binary servers |
 * | `memory(server)` | the SDK's in-memory pair to a server in this process | tests: no socket, no process |
 */

import { HARNESS_NAME } from "@agent-harness/core/Identity";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { ToolListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";

import type { IAiAuth } from "./Auth";
import { authenticatedFetch } from "./Auth";

/**
 * How long one tool call may take, by default, on every MCP server (`McpRuntime`, its HTTP transport): a
 * client's tool bundle may run a slow tool for minutes.
 */
export const DEFAULT_TIMEOUT_SECONDS = 300;

/** An open, initialised session: the client, and how to end it. */
export interface IAiMcpSession {
  readonly client: Client;
  close(): Promise<void>;
}

/** `onToolsChanged` is called when the server says its tool list changed. */
export interface IAiMcpTransport {
  open(onToolsChanged?: () => void): Promise<IAiMcpSession>;
}

/** The server side of a test: anything the SDK can `connect` a transport to (an `McpServer` or a low-level `Server`). */
export interface IMcpServerLike {
  connect(transport: Transport): Promise<void>;
  close(): Promise<void>;
}

const CLIENT_INFO = { name: HARNESS_NAME, version: "0.1.0" } as const;

async function connected(transport: Transport, onToolsChanged: (() => void) | undefined, after: () => Promise<void>): Promise<IAiMcpSession> {
  const client = new Client(CLIENT_INFO);
  if (onToolsChanged !== undefined) {
    client.setNotificationHandler(ToolListChangedNotificationSchema, () => {
      onToolsChanged();
    });
  }
  try {
    await client.connect(transport);
  } catch (error) {
    await after().catch(() => undefined);
    await client.close().catch(() => undefined);
    throw error;
  }
  return {
    client,
    close: async (): Promise<void> => {
      await client.close().catch(() => undefined);
      await after().catch(() => undefined);
    },
  };
}

export class HttpTransport implements IAiMcpTransport {
  /** `headers` may carry a token, `fetch` authenticates every request (bearer). */
  constructor(
    readonly url: string,
    private readonly headers: Readonly<Record<string, string>> = {},
    private readonly fetchImpl: typeof fetch | undefined = undefined,
    readonly timeoutSeconds: number = DEFAULT_TIMEOUT_SECONDS,
  ) {}

  async open(onToolsChanged?: () => void): Promise<IAiMcpSession> {
    const transport = new StreamableHTTPClientTransport(new URL(this.url), {
      requestInit: Object.keys(this.headers).length > 0 ? { headers: { ...this.headers } } : undefined,
      fetch: this.fetchImpl,
    });
    return connected(transport, onToolsChanged, async () => undefined);
  }

  toString(): string {
    return `HttpTransport(${this.url})`;
  }
}

export class StdioTransport implements IAiMcpTransport {
  /** The command and the env may carry a token: neither is in `toString()`. */
  constructor(
    private readonly command: readonly string[],
    private readonly env: Readonly<Record<string, string>> | undefined = undefined,
    private readonly cwd: string | undefined = undefined,
  ) {}

  async open(onToolsChanged?: () => void): Promise<IAiMcpSession> {
    const [command, ...args] = this.command;
    if (command === undefined) {
      throw new Error("a stdio transport needs a command");
    }
    const transport = new StdioClientTransport({
      command,
      args,
      env: this.env === undefined ? undefined : { ...this.env },
      cwd: this.cwd,
      stderr: "ignore",
    });
    return connected(transport, onToolsChanged, async () => undefined);
  }

  toString(): string {
    return "StdioTransport(...)";
  }
}

export class MemoryTransport implements IAiMcpTransport {
  constructor(private readonly server: IMcpServerLike) {}

  async open(onToolsChanged?: () => void): Promise<IAiMcpSession> {
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await this.server.connect(serverSide);
    return connected(clientSide, onToolsChanged, async () => this.server.close());
  }
}

export function http(
  url: string,
  options: {
    readonly headers?: Readonly<Record<string, string>>;
    /** Authenticates each request (bearer); a request it cannot authenticate is never sent. */
    readonly auth?: IAiAuth;
    readonly fetch?: typeof fetch;
    readonly timeoutSeconds?: number;
  } = {},
): HttpTransport {
  const fetchFn = options.auth === undefined ? options.fetch : authenticatedFetch(options.auth, options.fetch);
  return new HttpTransport(url, { ...options.headers }, fetchFn, options.timeoutSeconds ?? DEFAULT_TIMEOUT_SECONDS);
}

export function stdio(
  command: readonly string[],
  options: { readonly env?: Readonly<Record<string, string>>; readonly cwd?: string } = {},
): StdioTransport {
  return new StdioTransport([...command], options.env, options.cwd);
}

export function memory(server: IMcpServerLike): MemoryTransport {
  return new MemoryTransport(server);
}
