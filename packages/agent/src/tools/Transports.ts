
import { HARNESS_NAME } from "@agent-harness/core/Identity";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { ToolListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";

import type { IAiAuth } from "./Auth";
import { authenticatedFetch } from "./Auth";

export const DEFAULT_TIMEOUT_SECONDS = 300;

export interface IAiMcpSession {
  readonly client: Client;
  close(): Promise<void>;
}

export interface IAiMcpTransport {
  open(onToolsChanged?: () => void): Promise<IAiMcpSession>;
}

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
