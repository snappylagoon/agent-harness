import { mcpBindings } from "./HostBindings";
import type { McpErrorCode as McpErrorCodeType } from "./HostBindings";
import type { McpHostBindings } from "@agent-harness/plugin-sdk";
import { AiErrorCode } from "@agent-harness/plugin-sdk";
import type { McpLoading } from "@agent-harness/plugin-sdk";
import type { AiToolSpec, IAiMcpTransport } from "@agent-harness/plugin-sdk";
import type { IToolEntry } from "@agent-harness/plugin-sdk";


type McpRuntimeInstance = InstanceType<McpHostBindings["McpRuntime"]>;

export const McpStatus = { Disabled: "disabled", Idle: "idle", Connecting: "connecting", Connected: "connected", Failed: "failed" } as const;
export type McpStatus = (typeof McpStatus)[keyof typeof McpStatus];

export const McpOrigin = { Config: "config", User: "user", Session: "session" } as const;
export type McpOrigin = string;

export const sessionOrigin = (sessionId: string): McpOrigin => `${McpOrigin.Session}:${sessionId}`;

export const isSessionOrigin = (origin: McpOrigin): boolean => origin.startsWith(`${McpOrigin.Session}:`);

export type McpTransportSpec =
  | { readonly kind: "http"; readonly url: string; readonly headers: Readonly<Record<string, string>> }
  | { readonly kind: "stdio"; readonly command: readonly string[]; readonly env: Readonly<Record<string, string>>; readonly cwd?: string };

export interface McpServerSpec {
  readonly id: string;
  readonly transport: McpTransportSpec;
  readonly enabled: boolean;
  readonly trustAnnotations: boolean;
  readonly timeoutSeconds?: number;
  readonly loading?: McpLoading;
  readonly origin: McpOrigin;
}

export interface McpPolicy {
  readonly allowedUrls?: readonly string[];
  readonly blockedUrls?: readonly string[];
  readonly allowInsecure?: boolean;
}


export class McpServerError extends Error {
  constructor(
    readonly code: McpErrorCodeType | typeof AiErrorCode.VersionRecordFailed,
    message: string,
  ) {
    super(message);
    this.name = "McpServerError";
  }
}

export interface McpToolView {
  readonly name: string;
  readonly description: string;
  readonly access: string;
}

interface McpServerFacts {
  readonly id: string;
  readonly transport: "http" | "stdio";
  readonly target: string;
  readonly origin: McpOrigin;
  readonly enabled: boolean;
  readonly loading: McpLoading;
  readonly tools: readonly McpToolView[];
}

export type McpServerView =
  | (McpServerFacts & { readonly status: typeof McpStatus.Disabled | typeof McpStatus.Idle | typeof McpStatus.Connecting })
  | (McpServerFacts & { readonly status: typeof McpStatus.Connected; readonly connectedAt: string })
  | (McpServerFacts & { readonly status: typeof McpStatus.Failed; readonly error: string });

export interface McpDeps {
  readonly registerTool: (id: string, entry: IToolEntry) => () => void;
  readonly resolveSecret: (reference: string) => Promise<string>;
  readonly transportOf?: (spec: McpServerSpec, headers: Readonly<Record<string, string>>, env: Readonly<Record<string, string>>) => IAiMcpTransport;
  readonly onChange?: () => void;
  readonly now?: () => Date;
}

export const SERVER_ID = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
const SECRET_NAME = /authorization|token|key|secret|password|cookie|credential/i;
const REFERENCE = /^secret:[a-z][a-z0-9_-]*:.+$/;

export function checkSecrets(kind: "header" | "environment variable", values: Readonly<Record<string, string>>): void {
  for (const [name, value] of Object.entries(values)) {
    if (SECRET_NAME.test(name) && !REFERENCE.test(value.replace(/^Bearer\s+/i, "").trim())) {
      throw new McpServerError(mcpBindings().McpErrorCode.Invalid, `the ${kind} ${name} looks like a secret: write it as a reference (secret:env:NAME), not the value`);
    }
  }
}

const matches = (pattern: string, text: string): boolean => new RegExp(`^${pattern.split("*").map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`).test(text);

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

export function checkPolicy(spec: McpServerSpec, policy: McpPolicy): void {
  if (spec.origin !== McpOrigin.User) {
    return;
  }
  if (spec.transport.kind !== "http") {
    throw new McpServerError(mcpBindings().McpErrorCode.Refused, "a person may connect an http server, not a command: a command is declared in the plugins file or shipped by a bundle");
  }
  const url = new URL(spec.transport.url);
  if (url.protocol === "http:" && !LOCAL_HOSTS.has(url.hostname) && policy.allowInsecure !== true) {
    throw new McpServerError(mcpBindings().McpErrorCode.Refused, `${spec.transport.url} is plain http to another machine: use https`);
  }
  const shown = `${url.origin}${url.pathname}`;
  if (policy.blockedUrls?.some((pattern) => matches(pattern, shown)) === true) {
    throw new McpServerError(mcpBindings().McpErrorCode.Refused, `${shown} is blocked by this deployment's policy`);
  }
  if (policy.allowedUrls !== undefined && !policy.allowedUrls.some((pattern) => matches(pattern, shown))) {
    throw new McpServerError(mcpBindings().McpErrorCode.Refused, `${shown} is not a URL this deployment's policy allows`);
  }
}

export function checkSpec(spec: McpServerSpec): void {
  if (!SERVER_ID.test(spec.id)) {
    throw new McpServerError(mcpBindings().McpErrorCode.Invalid, `"${spec.id}" is not a server id: lowercase words joined by single hyphens`);
  }
  if (spec.transport.kind === "http") {
    let url: URL;
    try {
      url = new URL(spec.transport.url);
    } catch {
      throw new McpServerError(mcpBindings().McpErrorCode.Invalid, `"${spec.transport.url}" is not a URL`);
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      throw new McpServerError(mcpBindings().McpErrorCode.Invalid, `${url.protocol} is not http or https`);
    }
    if (url.username !== "" || url.password !== "") {
      throw new McpServerError(mcpBindings().McpErrorCode.Invalid, "a URL carries no credentials: use a header with a secret reference");
    }
    if (!isSessionOrigin(spec.origin)) {
      checkSecrets("header", spec.transport.headers);
    }
  } else {
    if (spec.transport.command.length === 0 || spec.transport.command[0] === "") {
      throw new McpServerError(mcpBindings().McpErrorCode.Invalid, "a command server needs a command");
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

type McpState =
  | { readonly status: typeof McpStatus.Disabled | typeof McpStatus.Idle | typeof McpStatus.Connecting }
  | { readonly status: typeof McpStatus.Connected; readonly runtime: McpRuntimeInstance; readonly tools: readonly McpToolView[]; readonly removers: readonly (() => void)[]; readonly connectedAt: Date }
  | { readonly status: typeof McpStatus.Failed; readonly error: string };

type Held = {
  spec: McpServerSpec;
  state: McpState;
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
      throw new McpServerError(mcpBindings().McpErrorCode.NotFound, `no MCP server named ${id}`);
    }
    return found;
  }

  private serial<T>(held: Held, work: () => Promise<T>): Promise<T> {
    const run = held.queue.then(work, work);
    held.queue = run.catch(() => undefined);
    return run;
  }

  declare(spec: McpServerSpec): void {
    checkSpec(spec);
    if (this.held.has(spec.id)) {
      throw new McpServerError(mcpBindings().McpErrorCode.Exists, `an MCP server named ${spec.id} is already declared`);
    }
    this.held.set(spec.id, { spec, state: resting(spec), queue: Promise.resolve() });
    this.changed();
  }

  connect(id: string): Promise<McpServerView> {
    const held = this.one(id);
    return this.serial(held, async () => {
      await this.close(held);
      held.state = { status: McpStatus.Connecting };
      this.changed();
      let runtime: McpRuntimeInstance | null = null;
      const removers: (() => void)[] = [];
      try {
        const spec = held.spec;
        const headers = spec.transport.kind === "http" ? await this.resolved(spec.transport.headers) : {};
        const env = spec.transport.kind === "stdio" ? await this.resolved(spec.transport.env) : {};
        const transport = this.deps.transportOf?.(spec, headers, env) ?? (spec.transport.kind === "http" ? mcpBindings().mcpHttp(spec.transport.url, { headers }) : mcpBindings().mcpStdio(spec.transport.command, { env, ...(spec.transport.cwd === undefined ? {} : { cwd: spec.transport.cwd }) }));
        runtime = new (mcpBindings().McpRuntime)(spec.id, transport, { trustAnnotations: spec.trustAnnotations, ...(spec.timeoutSeconds === undefined ? {} : { timeoutSeconds: spec.timeoutSeconds }) });
        await runtime.open();
        const listed: AiToolSpec[] = await runtime.tools(mcpBindings().aiToolListEverything());
        const tools: McpToolView[] = [];
        for (const tool of listed) {
          const name = `${spec.id}${mcpBindings().TOOL_NAME_SEPARATOR}${tool.tool.name}`;
          removers.push(this.deps.registerTool(name, mcpBindings().runtimeToolEntry(runtime, tool)));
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
        throw new McpServerError(mcpBindings().McpErrorCode.ConnectFailed, `${held.spec.id}: ${reason}`);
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
    }
  }

  disconnect(id: string): Promise<McpServerView> {
    const held = this.one(id);
    return this.serial(held, async () => {
      await this.close(held);
      held.state = resting(held.spec);
      this.changed();
      return this.view(held);
    });
  }

  async setEnabled(id: string, enabled: boolean): Promise<McpServerView> {
    const held = this.one(id);
    held.spec = { ...held.spec, enabled };
    return enabled ? await this.connect(id) : await this.disconnect(id);
  }

  setLoading(id: string, loading: McpLoading): McpServerView {
    const held = this.one(id);
    held.spec = { ...held.spec, loading };
    this.changed();
    return this.view(held);
  }

  async remove(id: string): Promise<void> {
    const held = this.one(id);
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
    const facts = { id: spec.id, transport: spec.transport.kind, target: targetOf(spec), origin: spec.origin, enabled: spec.enabled, loading: spec.loading ?? mcpBindings().MCP_LOADING.OnDemand };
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

  async dispose(): Promise<void> {
    await Promise.all([...this.held.values()].map((held) => this.serial(held, () => this.close(held))));
  }
}
