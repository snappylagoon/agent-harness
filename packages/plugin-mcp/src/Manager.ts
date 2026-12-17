import { AiErrorCode, McpErrorCode, MCP_LOADING } from "@agent-harness/core";
import type { McpLoading } from "@agent-harness/core";
import { McpRuntime, TOOL_NAME_SEPARATOR, aiToolListEverything, mcpHttp, mcpStdio } from "@agent-harness/agent";
import type { AiToolSpec, IAiMcpTransport } from "@agent-harness/agent";
import type { IToolEntry } from "@agent-harness/kernel";
import { runtimeToolEntry } from "@agent-harness/plugin-tools";

/**
 * MCP servers (docs/MCP.md): what is declared, what is connected, and the tools each one puts in the `tools` registry.
 *
 * A server is one of two transports: `http` (a URL, headers) or `stdio` (a command, env, which starts a process). It has an id (`github`), and its
 * tools are registered as `<id>___<tool>`, so the permission rules and the enabled list name them as they name any tool. Each server is in one state
 * of `McpStatus`; a server that cannot connect is `failed` with the reason, and the others are not affected.
 *
 * Secrets are never written here: a header or an environment variable that carries one (its name says so: authorization, token, key, secret, password,
 * cookie) must be a secret reference (`secret:env:GITHUB_TOKEN`), resolved when the server connects.
 */

/** The state of one server. `disabled` and `idle` are not connected; `failed` says why in `error`. */
export const McpStatus = { Disabled: "disabled", Idle: "idle", Connecting: "connecting", Connected: "connected", Failed: "failed" } as const;
export type McpStatus = (typeof McpStatus)[keyof typeof McpStatus];

/** Where a server was declared: the plugin's options, a person (the settings screen, `/mcp:connect`), a bundle that ships it, or one session (`session:<id>`). */
export const McpOrigin = { Config: "config", User: "user", Session: "session" } as const;
export type McpOrigin = string;

/** The origin of a server declared for one session only (a client's own servers, docs/MCP.md "Session servers"): not kept, not in the history. */
export const sessionOrigin = (sessionId: string): McpOrigin => `${McpOrigin.Session}:${sessionId}`;

/** Whether `origin` is a session's (`session:<id>`). */
export const isSessionOrigin = (origin: McpOrigin): boolean => origin.startsWith(`${McpOrigin.Session}:`);

export type McpTransportSpec =
  | { readonly kind: "http"; readonly url: string; readonly headers: Readonly<Record<string, string>> }
  | { readonly kind: "stdio"; readonly command: readonly string[]; readonly env: Readonly<Record<string, string>>; readonly cwd?: string };

export interface McpServerSpec {
  readonly id: string;
  readonly transport: McpTransportSpec;
  /** Connect when the plugin starts (default true). A server that is not enabled is declared and left alone. */
  readonly enabled: boolean;
  /** Trust the server's own read-only hints, so a tool it marks read-only runs unasked. Off: every tool of it is asked about. */
  readonly trustAnnotations: boolean;
  readonly timeoutSeconds?: number;
  /** How its tools reach the model: `always` every request, `on_demand` (the default) only once `load_tools` loaded them. */
  readonly loading?: McpLoading;
  readonly origin: McpOrigin;
}

/** What a deployment lets be connected. Servers of the `config` origin and bundles are the operator's own and are not held to `allowedUrls`. */
export interface McpPolicy {
  /** A person (`user` origin) may connect only to a URL that matches one of these patterns (`*` is any run of characters). Unset: any https URL, and http to this machine. */
  readonly allowedUrls?: readonly string[];
  readonly blockedUrls?: readonly string[];
  /** Plain `http` to another machine (default: refused, a bearer token would cross the network in clear). */
  readonly allowInsecure?: boolean;
}


export class McpServerError extends Error {
  constructor(
    readonly code: McpErrorCode | typeof AiErrorCode.VersionRecordFailed,
    message: string,
  ) {
    super(message);
    this.name = "McpServerError";
  }
}

export interface McpToolView {
  /** The name in the registry (`github___list_issues`). */
  readonly name: string;
  readonly description: string;
  readonly access: string;
}

/** What every server shows, whatever its state. */
interface McpServerFacts {
  readonly id: string;
  readonly transport: "http" | "stdio";
  /** Where it points, for a person: the URL without credentials or query, or the command. Never a secret. */
  readonly target: string;
  readonly origin: McpOrigin;
  readonly enabled: boolean;
  /** How its tools reach the model (`always` or `on_demand`). */
  readonly loading: McpLoading;
  /** The tools in the registry: none unless connected. */
  readonly tools: readonly McpToolView[];
}

/** A server as it is shown: one shape per state, so a `failed` server has its reason and a `connected` one its time, and no other has either. */
export type McpServerView =
  | (McpServerFacts & { readonly status: typeof McpStatus.Disabled | typeof McpStatus.Idle | typeof McpStatus.Connecting })
  | (McpServerFacts & { readonly status: typeof McpStatus.Connected; readonly connectedAt: string })
  | (McpServerFacts & { readonly status: typeof McpStatus.Failed; readonly error: string });

/** What the manager needs from its host: where tools go, how a reference is resolved, how a transport is made. */
export interface McpDeps {
  /** Register one tool; returns what removes it. */
  readonly registerTool: (id: string, entry: IToolEntry) => () => void;
  /** The value of a secret reference (`secret:env:NAME`); throws for one that names nothing. */
  readonly resolveSecret: (reference: string) => Promise<string>;
  /** Made for tests: a transport other than the real one. */
  readonly transportOf?: (spec: McpServerSpec, headers: Readonly<Record<string, string>>, env: Readonly<Record<string, string>>) => IAiMcpTransport;
  /** Told after any change of what is declared or connected. */
  readonly onChange?: () => void;
  readonly now?: () => Date;
}

export const SERVER_ID = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
const SECRET_NAME = /authorization|token|key|secret|password|cookie|credential/i;
const REFERENCE = /^secret:[a-z][a-z0-9_-]*:.+$/;

/** A header or variable that carries a secret must say where it comes from: a reference, not the value. */
export function checkSecrets(kind: "header" | "environment variable", values: Readonly<Record<string, string>>): void {
  for (const [name, value] of Object.entries(values)) {
    if (SECRET_NAME.test(name) && !REFERENCE.test(value.replace(/^Bearer\s+/i, "").trim())) {
      throw new McpServerError(McpErrorCode.Invalid, `the ${kind} ${name} looks like a secret: write it as a reference (secret:env:NAME), not the value`);
    }
  }
}

const matches = (pattern: string, text: string): boolean => new RegExp(`^${pattern.split("*").map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`).test(text);

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

/** Whether a person may connect `spec` under `policy`. Throws `mcp_server_refused` with why. */
export function checkPolicy(spec: McpServerSpec, policy: McpPolicy): void {
  if (spec.origin !== McpOrigin.User) {
    return;
  }
  if (spec.transport.kind !== "http") {
    throw new McpServerError(McpErrorCode.Refused, "a person may connect an http server, not a command: a command is declared in the plugins file or shipped by a bundle");
  }
  const url = new URL(spec.transport.url);
  if (url.protocol === "http:" && !LOCAL_HOSTS.has(url.hostname) && policy.allowInsecure !== true) {
    throw new McpServerError(McpErrorCode.Refused, `${spec.transport.url} is plain http to another machine: use https`);
  }
  const shown = `${url.origin}${url.pathname}`;
  if (policy.blockedUrls?.some((pattern) => matches(pattern, shown)) === true) {
    throw new McpServerError(McpErrorCode.Refused, `${shown} is blocked by this deployment's policy`);
  }
  if (policy.allowedUrls !== undefined && !policy.allowedUrls.some((pattern) => matches(pattern, shown))) {
    throw new McpServerError(McpErrorCode.Refused, `${shown} is not a URL this deployment's policy allows`);
  }
}

/** Validate a declared server; throws `mcp_server_invalid`. */
export function checkSpec(spec: McpServerSpec): void {
  if (!SERVER_ID.test(spec.id)) {
    throw new McpServerError(McpErrorCode.Invalid, `"${spec.id}" is not a server id: lowercase words joined by single hyphens`);
  }
  if (spec.transport.kind === "http") {
    let url: URL;
    try {
      url = new URL(spec.transport.url);
    } catch {
      throw new McpServerError(McpErrorCode.Invalid, `"${spec.transport.url}" is not a URL`);
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      throw new McpServerError(McpErrorCode.Invalid, `${url.protocol} is not http or https`);
    }
    if (url.username !== "" || url.password !== "") {
      throw new McpServerError(McpErrorCode.Invalid, "a URL carries no credentials: use a header with a secret reference");
    }
    // a session's server is the client's own (an editor gives its headers for its own session): the value is held, never shown or logged
    if (!isSessionOrigin(spec.origin)) {
      checkSecrets("header", spec.transport.headers);
    }
  } else {
    if (spec.transport.command.length === 0 || spec.transport.command[0] === "") {
      throw new McpServerError(McpErrorCode.Invalid, "a command server needs a command");
    }
    if (!isSessionOrigin(spec.origin)) {
      checkSecrets("environment variable", spec.transport.env);
    }
  }
}

function targetOf(spec: McpServerSpec): string {
  if (spec.transport.kind === "http") {
    const url = new URL(spec.transport.url);
    return `${url.origin}${url.pathname}`;
  }
  return spec.transport.command.join(" ");
}

/** What a server is doing: only a connected one holds a runtime, its tools and what removes them. */
type McpState =
  | { readonly status: typeof McpStatus.Disabled | typeof McpStatus.Idle | typeof McpStatus.Connecting }
  | { readonly status: typeof McpStatus.Connected; readonly runtime: McpRuntime; readonly tools: readonly McpToolView[]; readonly removers: readonly (() => void)[]; readonly connectedAt: Date }
  | { readonly status: typeof McpStatus.Failed; readonly error: string };

type Held = {
  spec: McpServerSpec;
  state: McpState;
  /** Calls on one server run one after another. */
  queue: Promise<unknown>;
};

const resting = (spec: McpServerSpec): McpState => ({ status: spec.enabled ? McpStatus.Idle : McpStatus.Disabled });

export class McpServers {
  private readonly held = new Map<string, Held>();

  constructor(private readonly deps: McpDeps) {}

  private changed(): void {
    this.deps.onChange?.();
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  private one(id: string): Held {
    const found = this.held.get(id);
    if (found === undefined) {
      throw new McpServerError(McpErrorCode.NotFound, `no MCP server named ${id}`);
    }
    return found;
  }

  private serial<T>(held: Held, work: () => Promise<T>): Promise<T> {
    const run = held.queue.then(work, work);
    held.queue = run.catch(() => undefined);
    return run;
  }

  /** Declare a server without connecting it. Throws `mcp_server_invalid` or `mcp_server_exists`. */
  declare(spec: McpServerSpec): void {
    checkSpec(spec);
    if (this.held.has(spec.id)) {
      throw new McpServerError(McpErrorCode.Exists, `an MCP server named ${spec.id} is already declared`);
    }
    this.held.set(spec.id, { spec, state: resting(spec), queue: Promise.resolve() });
    this.changed();
  }

  /** Connect a declared server: open it, list its tools, register them. A failure is the server's state (`failed`) and is also thrown as `mcp_connect_failed`. */
  connect(id: string): Promise<McpServerView> {
    const held = this.one(id);
    return this.serial(held, async () => {
      await this.close(held);
      held.state = { status: McpStatus.Connecting };
      this.changed();
      let runtime: McpRuntime | null = null;
      const removers: (() => void)[] = [];
      try {
        const spec = held.spec;
        const headers = spec.transport.kind === "http" ? await this.resolved(spec.transport.headers) : {};
        const env = spec.transport.kind === "stdio" ? await this.resolved(spec.transport.env) : {};
        const transport = this.deps.transportOf?.(spec, headers, env) ?? (spec.transport.kind === "http" ? mcpHttp(spec.transport.url, { headers }) : mcpStdio(spec.transport.command, { env, ...(spec.transport.cwd === undefined ? {} : { cwd: spec.transport.cwd }) }));
        runtime = new McpRuntime(spec.id, transport, { trustAnnotations: spec.trustAnnotations, ...(spec.timeoutSeconds === undefined ? {} : { timeoutSeconds: spec.timeoutSeconds }) });
        await runtime.open();
        const listed: AiToolSpec[] = await runtime.tools(aiToolListEverything());
        const tools: McpToolView[] = [];
        for (const tool of listed) {
          const name = `${spec.id}${TOOL_NAME_SEPARATOR}${tool.tool.name}`;
          removers.push(this.deps.registerTool(name, runtimeToolEntry(runtime, tool)));
          tools.push({ name, description: tool.tool.description ?? "", access: tool.access });
        }
        held.state = { status: McpStatus.Connected, runtime, tools, removers, connectedAt: this.now() };
      } catch (error) {
        for (const remove of removers) {
          remove();
        }
        await runtime?.aclose().catch(() => undefined);
        const reason = error instanceof Error ? error.message : String(error);
        held.state = { status: McpStatus.Failed, error: reason };
        this.changed();
        throw new McpServerError(McpErrorCode.ConnectFailed, `${held.spec.id}: ${reason}`);
      }
      this.changed();
      return this.view(held);
    });
  }

  private async resolved(values: Readonly<Record<string, string>>): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    for (const [name, value] of Object.entries(values)) {
      const bearer = /^Bearer\s+(.+)$/i.exec(value.trim());
      const reference = (bearer?.[1] ?? value).trim();
      out[name] = REFERENCE.test(reference) ? `${bearer === null ? "" : "Bearer "}${await this.deps.resolveSecret(reference)}` : value;
    }
    return out;
  }

  /** Take a connected server's tools out of the registry and close its session. Does nothing for a server that is not connected. */
  private async close(held: Held): Promise<void> {
    const state = held.state;
    if (state.status !== McpStatus.Connected) {
      return;
    }
    held.state = resting(held.spec);
    for (const remove of state.removers) {
      remove();
    }
    try {
      await state.runtime.aclose();
    } catch {
      // a server that is already gone
    }
  }

  /** Drop the connection and the tools; the server stays declared (idle). */
  disconnect(id: string): Promise<McpServerView> {
    const held = this.one(id);
    return this.serial(held, async () => {
      await this.close(held);
      held.state = resting(held.spec);
      this.changed();
      return this.view(held);
    });
  }

  /** Turn a server on or off: off disconnects it, on connects it. */
  async setEnabled(id: string, enabled: boolean): Promise<McpServerView> {
    const held = this.one(id);
    held.spec = { ...held.spec, enabled };
    return enabled ? await this.connect(id) : await this.disconnect(id);
  }

  /** Change how a server's tools reach the model. The registry is untouched: it takes effect at the next turn. */
  setLoading(id: string, loading: McpLoading): McpServerView {
    const held = this.one(id);
    held.spec = { ...held.spec, loading };
    this.changed();
    return this.view(held);
  }

  /** Forget a server: disconnect it and remove it from what is declared. */
  async remove(id: string): Promise<void> {
    const held = this.one(id);
    // forgotten at once (an id can be declared again straight away), closed after
    this.held.delete(id);
    this.changed();
    await this.serial(held, () => this.close(held));
  }

  specOf(id: string): McpServerSpec {
    return this.one(id).spec;
  }

  has(id: string): boolean {
    return this.held.has(id);
  }

  private view(held: Held): McpServerView {
    const spec = held.spec;
    const facts = { id: spec.id, transport: spec.transport.kind, target: targetOf(spec), origin: spec.origin, enabled: spec.enabled, loading: spec.loading ?? MCP_LOADING.OnDemand };
    const state = held.state;
    switch (state.status) {
      case McpStatus.Connected:
        return { ...facts, status: state.status, tools: state.tools, connectedAt: state.connectedAt.toISOString() };
      case McpStatus.Failed:
        return { ...facts, status: state.status, tools: [], error: state.error };
      default:
        return { ...facts, status: state.status, tools: [] };
    }
  }

  list(): readonly McpServerView[] {
    return [...this.held.values()].map((held) => this.view(held)).sort((a, b) => a.id.localeCompare(b.id));
  }

  /** Connect every enabled server that is idle, one failure not stopping the rest. Returns the failures. */
  async connectAll(): Promise<readonly McpServerError[]> {
    const failures: McpServerError[] = [];
    await Promise.all(
      [...this.held.values()]
        .filter((held) => held.state.status === McpStatus.Idle)
        .map(async (held) => {
          try {
            await this.connect(held.spec.id);
          } catch (error) {
            if (error instanceof McpServerError) {
              failures.push(error);
            }
          }
        }),
    );
    return failures;
  }

  /** Close everything (the plugin is going). */
  async dispose(): Promise<void> {
    await Promise.all([...this.held.values()].map((held) => this.serial(held, () => this.close(held))));
  }
}
