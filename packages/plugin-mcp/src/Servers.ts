import { CommandAccess, CommandArgumentType, CommandKind, CommandOrigin, CommandRequires, definePlugin, PluginCapability } from "@agent-harness/kernel";
import type { ICommandArgument, ICommandEntry, ICommandOutcome } from "@agent-harness/kernel";
import { Service } from "@deepseek-ai/cordis";
import type { Context } from "@deepseek-ai/cordis";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";

import { AiErrorCode, McpErrorCode, MCP_LOADING } from "@agent-harness/core";
import type { McpLoading } from "@agent-harness/core";
import { MCP_VERSION_KIND, McpVersionSource, mcpSnapshotOf } from "./History";
import type { McpActor } from "./History";
import { mcpInstallRuntime } from "./Install";
import { registerRuntime } from "@agent-harness/plugin-tools";
import { McpOrigin, McpServerError, McpServers, McpStatus, checkPolicy, checkSpec, isSessionOrigin, sessionOrigin } from "./Manager";
import type { McpPolicy, McpServerSpec, McpServerView } from "./Manager";

declare module "@deepseek-ai/cordis" {
  interface Context {
    /** The MCP servers: declared, connected, their tools in the `tools` registry (docs/MCP.md). */
    mcp: McpService;
  }
  interface Events {
    /** What is declared or connected changed. */
    "mcp/changed"(): void;
    /** A server could not connect when the plugin started: its id and why (never a secret). */
    "mcp/warned"(warning: { readonly id: string; readonly message: string }): void;
  }
}

/** One server as the plugins file or a bundle's `.mcp.json` writes it: a URL with headers, or a command with arguments and environment. */
export const McpServerOptionSchema = z.looseObject({
  url: z.string().optional(),
  headers: z.record(z.string(), z.string()).optional(),
  command: z.union([z.string(), z.array(z.string())]).optional(),
  args: z.array(z.string()).optional(),
  env: z.record(z.string(), z.string()).optional(),
  cwd: z.string().optional(),
  enabled: z.boolean().optional(),
  trustAnnotations: z.boolean().optional(),
  timeoutSeconds: z.number().positive().optional(),
  /** `always` or `on_demand` (default): see `McpServerSpec.loading`. */
  loading: z.enum([MCP_LOADING.Always, MCP_LOADING.OnDemand]).optional(),
});
export type McpServerOption = z.infer<typeof McpServerOptionSchema>;

/** A server's options as a spec. Throws `mcp_server_invalid` when it is neither a URL nor a command. */
export function specOf(id: string, option: McpServerOption, origin: string): McpServerSpec {
  const common = { id, enabled: option.enabled ?? true, trustAnnotations: option.trustAnnotations ?? false, origin, ...(option.timeoutSeconds === undefined ? {} : { timeoutSeconds: option.timeoutSeconds }), ...(option.loading === undefined ? {} : { loading: option.loading }) };
  if (option.url !== undefined) {
    return { ...common, transport: { kind: "http", url: option.url, headers: option.headers ?? {} } };
  }
  if (option.command !== undefined) {
    const command = typeof option.command === "string" ? [option.command, ...(option.args ?? [])] : [...option.command, ...(option.args ?? [])];
    return { ...common, transport: { kind: "stdio", command, env: option.env ?? {}, ...(option.cwd === undefined ? {} : { cwd: option.cwd }) } };
  }
  throw new McpServerError(McpErrorCode.Invalid, `${id} has neither a url nor a command`);
}

/** `${NAME}` standing alone (or after `Bearer `) is how a bundle names an environment variable for a secret: here it is the reference `secret:env:NAME`. */
const WHOLE_VARIABLE = /^(Bearer\s+)?\$\{([A-Za-z_][A-Za-z0-9_]*)\}$/;

const fillIn = (value: string, folder: string): string => {
  const whole = WHOLE_VARIABLE.exec(value.trim());
  return whole === null ? value.replaceAll("${CLAUDE_PLUGIN_ROOT}", folder) : `${whole[1] ?? ""}secret:env:${whole[2]}`;
};

const fillAll = (values: Readonly<Record<string, string>> | undefined, folder: string): Record<string, string> | undefined =>
  values === undefined ? undefined : Object.fromEntries(Object.entries(values).map(([name, value]) => [name, fillIn(value, folder)]));

/**
 * A server of a bundle (`.mcp.json`, `mcpServers` of its manifest), as a spec that is off until a person connects it. `${CLAUDE_PLUGIN_ROOT}` is the bundle's folder,
 * and a value that is only `${NAME}` is a reference to that environment variable, never read here. The id is `<bundle>-<server>`. Throws `mcp_server_invalid`.
 */
export function bundleServerSpec(bundle: string, name: string, raw: unknown, folder: string): McpServerSpec {
  const parsed = McpServerOptionSchema.safeParse(raw);
  if (!parsed.success) {
    throw new McpServerError(McpErrorCode.Invalid, `${name}: ${parsed.error.issues.map((issue) => issue.message).join("; ")}`);
  }
  const option = parsed.data;
  if ((option as { type?: unknown }).type === "sse") {
    throw new McpServerError(McpErrorCode.Invalid, `${name} is an sse server: only http and stdio are supported`);
  }
  const id = `${bundle}-${name}`.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  const headers = fillAll(option.headers, folder);
  const env = fillAll(option.env, folder);
  const command = typeof option.command === "string" ? fillIn(option.command, folder) : option.command?.map((one) => fillIn(one, folder));
  const made = specOf(
    id,
    {
      ...option,
      enabled: false,
      ...(option.url === undefined ? {} : { url: fillIn(option.url, folder) }),
      ...(headers === undefined ? {} : { headers }),
      ...(env === undefined ? {} : { env }),
      ...(command === undefined ? {} : { command }),
      ...(option.args === undefined ? {} : { args: option.args.map((one) => fillIn(one, folder)) }),
      ...(option.cwd === undefined ? {} : { cwd: fillIn(option.cwd, folder) }),
    },
    `bundle:${bundle}`,
  );
  checkSpec(made);
  return made;
}

export interface IMcpServersOptions {
  /** Servers declared here: `{ github: { url, headers: { Authorization: "secret:env:GITHUB_TOKEN" } }, files: { command: "npx", args: [...] } }`. */
  readonly servers?: Readonly<Record<string, McpServerOption>>;
  /** Where the servers a person connects are kept (`mcp-servers.json`). Left out, those last until the host stops. */
  readonly stateDir?: string;
  readonly policy?: McpPolicy;
  /** Connect the enabled servers when the plugin starts (default true). */
  readonly autoConnect?: boolean;
  /** Give the model the `mcp_install` tool (default true): it connects a server by URL or by command, and asks a person before every call (`Install.ts`). */
  readonly installTool?: boolean;
}

/** One server a client gives for its own session: a URL with headers, or a command with arguments and environment (exactly one of the two). */
export interface IMcpSessionServer {
  /** The client's name for it; the id is `acp-<short session id>-<name>`. */
  readonly name: string;
  readonly url?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly command?: string;
  readonly args?: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
  readonly cwd?: string;
}

/** The id prefix of a session's servers: it names the client kind that gives them, so none clashes with a configured or a person's server. */
const SESSION_SERVER_PREFIX = "acp";
const SESSION_NAME_MAX = 32;

/** The id of a session's server: `acp-<last 8 letters or digits of the session id>-<name, lowercased and hyphenated>`. Throws `mcp_server_invalid` for a name with nothing to map. */
export function sessionServerId(sessionId: string, name: string): string {
  const short = sessionId.toLowerCase().replace(/[^a-z0-9]/g, "").slice(-8);
  const mapped = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  if (short === "" || mapped === "" || mapped.length > SESSION_NAME_MAX) {
    throw new McpServerError(McpErrorCode.Invalid, `"${name}" cannot be a server name: use 1 to ${SESSION_NAME_MAX} letters, digits or hyphens`);
  }
  return `${SESSION_SERVER_PREFIX}-${short}-${mapped}`;
}

/** What a person gives to connect a server. */
export interface IMcpConnectInput {
  readonly id: string;
  /** Needed for a server that is not declared yet; a declared one is connected as it is. */
  readonly url?: string;
  /** Header name to value; a secret-bearing one is a reference (`secret:env:NAME`). */
  readonly headers?: Readonly<Record<string, string>>;
  readonly trustAnnotations?: boolean;
}

const UserFile = z.object({
  version: z.literal(1),
  /** Whether a server that is not a person's (the plugins file, a bundle) is on, once a person has said so: it stays so after a restart. */
  overrides: z.record(z.string(), z.boolean()).default({}),
  /** A person's choice of how a server's tools load, by server id (any origin): it stays so after a restart. */
  loadings: z.record(z.string(), z.enum([MCP_LOADING.Always, MCP_LOADING.OnDemand])).default({}),
  servers: z.array(
    z.object({
      id: z.string(),
      /** An http server has a url; a command server (added by the model through `mcp_install`, with a person's approval) has a command. */
      url: z.string().optional(),
      headers: z.record(z.string(), z.string()).default({}),
      command: z.array(z.string()).optional(),
      env: z.record(z.string(), z.string()).default({}),
      cwd: z.string().optional(),
      enabled: z.boolean().default(true),
      trustAnnotations: z.boolean().default(false),
    }),
  ),
});

/** The service: the manager, the policy, and what a person may do. */
export class McpService extends Service {
  /** A person's choice to connect or disconnect a server declared elsewhere (the plugins file, a bundle). */
  private readonly overrides = new Map<string, boolean>();

  /** A person's choice of how a server's tools load, by id (any origin). */
  private readonly loadings = new Map<string, McpLoading>();

  constructor(
    ctx: Context,
    readonly servers: McpServers,
    private readonly policy: McpPolicy,
    private readonly stateFile: string | null,
  ) {
    super(ctx, "mcp");
  }

  private persist(): void {
    if (this.stateFile === null) {
      return;
    }
    const users = this.servers
      .list()
      .filter((view) => view.origin === McpOrigin.User)
      .map((view) => this.servers.specOf(view.id))
      .map((spec) =>
        spec.transport.kind === "http"
          ? { id: spec.id, url: spec.transport.url, headers: spec.transport.headers, enabled: spec.enabled, trustAnnotations: spec.trustAnnotations }
          : { id: spec.id, command: [...spec.transport.command], env: spec.transport.env, ...(spec.transport.cwd === undefined ? {} : { cwd: spec.transport.cwd }), enabled: spec.enabled, trustAnnotations: spec.trustAnnotations },
      );
    mkdirSync(dirname(this.stateFile), { recursive: true });
    writeFileSync(this.stateFile, `${JSON.stringify({ version: 1, overrides: Object.fromEntries(this.overrides), loadings: Object.fromEntries(this.loadings), servers: users }, null, 2)}\n`, "utf8");
  }

  /** Load what people connected before (`stateDir`). Never connects; a file that cannot be read is skipped. */
  restore(): void {
    if (this.stateFile === null || !existsSync(this.stateFile)) {
      return;
    }
    try {
      const saved = UserFile.parse(JSON.parse(readFileSync(this.stateFile, "utf8")));
      for (const [id, enabled] of Object.entries(saved.overrides)) {
        this.overrides.set(id, enabled);
      }
      for (const [id, loading] of Object.entries(saved.loadings)) {
        this.loadings.set(id, loading);
      }
      for (const one of saved.servers) {
        const transport: McpServerSpec["transport"] | null =
          one.url !== undefined ? { kind: "http", url: one.url, headers: one.headers } : one.command !== undefined ? { kind: "stdio", command: one.command, env: one.env, ...(one.cwd === undefined ? {} : { cwd: one.cwd }) } : null;
        if (transport !== null) {
          this.servers.declare({ id: one.id, transport, enabled: one.enabled, trustAnnotations: one.trustAnnotations, origin: McpOrigin.User, ...this.loadingOf(one.id) });
        }
      }
    } catch (error) {
      console.warn(`mcp servers file ${this.stateFile} could not be read: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** True once the plugin has connected what it started with: a server declared after that (by a bundle) is connected as soon as it is declared, when it is on. */
  private live = false;

  /** The plugin has started: from now `declareExternal` connects a server that is on. */
  markLive(): void {
    this.live = true;
  }

  /** Declare a server that is not a person's (the plugins file, a bundle): as it says, unless a person has since connected or disconnected it. */
  declareExternal(spec: McpServerSpec): void {
    const chosen = this.overrides.get(spec.id);
    const declared = { ...(chosen === undefined ? spec : { ...spec, enabled: chosen }), ...this.loadingOf(spec.id) };
    this.servers.declare(declared);
    if (this.live && declared.enabled) {
      this.servers.connect(declared.id).catch((error: unknown) => {
        this.ctx.emit("mcp/warned", { id: declared.id, message: error instanceof McpServerError ? error.message.replace(`${declared.id}: `, "") : String(error) });
      });
    }
  }

  /** The person's saved `loading` of a server as a spec fragment: nothing when they never chose. */
  private loadingOf(id: string): { loading?: McpLoading } {
    const chosen = this.loadings.get(id);
    return chosen === undefined ? {} : { loading: chosen };
  }

  /** A person changes how a server's tools reach the model (`always` or `on_demand`); kept across restarts. Takes effect at the next turn. */
  async setLoading(id: string, loading: McpLoading, actor: McpActor = {}): Promise<McpServerView> {
    const view = this.servers.setLoading(id, loading);
    this.loadings.set(id, loading);
    this.persist();
    await this.recordSpec(id, actor);
    return view;
  }

  /**
   * Record the spec of a server a person connected as the next version of its history (a server of the plugins file or a bundle has none). Best effort: a
   * store that fails is logged and the change stands. Nothing is written when the content is the latest (the history dedupes by hash).
   */
  private async recordSpec(id: string, actor: McpActor): Promise<void> {
    const seam = this.ctx.get("versions");
    if (seam === undefined || actor.record === false || !this.servers.has(id)) {
      return;
    }
    const spec = this.servers.specOf(id);
    if (spec.origin !== McpOrigin.User) {
      return;
    }
    try {
      await seam.record(MCP_VERSION_KIND, id, mcpSnapshotOf(spec), { author: actor.author ?? null, source: actor.source ?? McpVersionSource.Api });
    } catch (error) {
      console.warn(`mcp history could not record '${id}': ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /**
   * Declare and connect the servers a client gives for one session (docs/MCP.md "Session servers"). Not kept (`mcp-servers.json` holds a person's only), no history, no
   * policy of URLs (the client runs its own machine). All specs are checked first, so one that is invalid declares nothing; a server that does not connect stays
   * `failed` for the session and is returned as such, the others still run. A name already attached for the session is `mcp_server_exists`.
   */
  async attachSession(sessionId: string, specs: readonly IMcpSessionServer[]): Promise<readonly McpServerView[]> {
    const made = specs.map((one): McpServerSpec => {
      const id = sessionServerId(sessionId, one.name);
      if ((one.url === undefined) === (one.command === undefined)) {
        throw new McpServerError(McpErrorCode.Invalid, `${one.name}: give either a url or a command`);
      }
      const transport: McpServerSpec["transport"] =
        one.url !== undefined
          ? { kind: "http", url: one.url, headers: one.headers ?? {} }
          : { kind: "stdio", command: [one.command ?? "", ...(one.args ?? [])], env: one.env ?? {}, ...(one.cwd === undefined ? {} : { cwd: one.cwd }) };
      const spec: McpServerSpec = { id, transport, enabled: true, trustAnnotations: false, origin: sessionOrigin(sessionId) };
      checkSpec(spec);
      return spec;
    });
    const seen = new Set<string>();
    for (const spec of made) {
      if (seen.has(spec.id) || this.servers.has(spec.id)) {
        throw new McpServerError(McpErrorCode.Exists, `${spec.id} is already attached for this session`);
      }
      seen.add(spec.id);
    }
    for (const spec of made) {
      this.servers.declare(spec);
    }
    await Promise.all(made.map((spec) => this.servers.connect(spec.id).catch(() => undefined)));
    return this.servers.list().filter((view) => seen.has(view.id));
  }

  /** Disconnect and forget every server of one session; the ids removed (none when it had none). */
  async detachSession(sessionId: string): Promise<readonly string[]> {
    const origin = sessionOrigin(sessionId);
    const ids = this.servers.list().filter((view) => view.origin === origin).map((view) => view.id);
    await Promise.all(ids.map((id) => this.servers.remove(id)));
    return ids;
  }

  /** Remember that a person turned a server on or off, when it is one they did not add (a server they added keeps its own flag). */
  private choose(id: string, enabled: boolean): void {
    const origin = this.servers.specOf(id).origin;
    if (origin !== McpOrigin.User && !isSessionOrigin(origin)) {
      this.overrides.set(id, enabled);
      this.persist();
    }
  }

  /** A person connects an http server: checked against the policy, declared, kept, connected. A server that does not connect stays declared as `failed`, and the error is thrown. */
  async connect(input: IMcpConnectInput, actor: McpActor = {}): Promise<McpServerView> {
    if (this.servers.has(input.id)) {
      // a declared server (the plugins file, a bundle, one connected before) is connected again, not replaced
      this.choose(input.id, true);
      try {
        return await this.servers.setEnabled(input.id, true);
      } finally {
        await this.recordSpec(input.id, actor);
      }
    }
    if (input.url === undefined) {
      throw new McpServerError(McpErrorCode.Invalid, `${input.id} is not declared: give its URL to connect it`);
    }
    const spec: McpServerSpec = { id: input.id, transport: { kind: "http", url: input.url, headers: input.headers ?? {} }, enabled: true, trustAnnotations: input.trustAnnotations ?? false, origin: McpOrigin.User };
    checkSpec(spec);
    checkPolicy(spec, this.policy);
    this.servers.declare(spec);
    this.persist();
    await this.recordSpec(spec.id, actor);
    return await this.servers.connect(spec.id);
  }

  /**
   * A server started by a command, connected on a person's approval of the exact command (the model's `mcp_install` asks every call; Settings and `/mcp:connect` never take a
   * command). Declared as the person's, kept, connected; a server that does not connect stays declared as `failed` and the error is thrown.
   */
  async connectCommand(input: { readonly id: string; readonly command: readonly string[]; readonly env?: Readonly<Record<string, string>>; readonly cwd?: string; readonly trustAnnotations?: boolean }, actor: McpActor = {}): Promise<McpServerView> {
    if (this.servers.has(input.id)) {
      throw new McpServerError(McpErrorCode.Exists, `${input.id} is already declared: remove it first, or connect it by its id`);
    }
    const spec: McpServerSpec = {
      id: input.id,
      transport: { kind: "stdio", command: input.command, env: input.env ?? {}, ...(input.cwd === undefined ? {} : { cwd: input.cwd }) },
      enabled: true,
      trustAnnotations: input.trustAnnotations ?? false,
      origin: McpOrigin.User,
    };
    checkSpec(spec);
    this.servers.declare(spec);
    this.persist();
    await this.recordSpec(spec.id, actor);
    return await this.servers.connect(spec.id);
  }

  async disconnect(id: string, actor: McpActor = {}): Promise<McpServerView> {
    this.choose(id, false);
    try {
      return await this.servers.setEnabled(id, false);
    } finally {
      this.persist();
      await this.recordSpec(id, actor);
    }
  }

  /** Forget a server a person connected. A server of the plugins file or a bundle is not theirs to remove: it is disconnected, not forgotten. */
  async remove(id: string, actor: McpActor = {}): Promise<{ readonly version: number | null }> {
    const spec = this.servers.specOf(id);
    if (spec.origin !== McpOrigin.User) {
      throw new McpServerError(McpErrorCode.Refused, `${id} is declared in the plugins file or a bundle, not connected by a person: disconnect it, or remove it there`);
    }
    // the history records first (the current content when it is not recorded yet, then a tombstone): a store that is kept and fails refuses the remove
    const seam = this.ctx.get("versions");
    let version: number | null = null;
    if (seam !== undefined) {
      try {
        const options = { author: actor.author ?? null, source: actor.source ?? McpVersionSource.Api };
        await seam.record(MCP_VERSION_KIND, id, mcpSnapshotOf(spec), options);
        version = (await seam.record(MCP_VERSION_KIND, id, null, options)).version;
      } catch (error) {
        throw new McpServerError(AiErrorCode.VersionRecordFailed, `the history could not record the removal of ${id}, so nothing was removed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    await this.servers.remove(id);
    // a server added again under the same id starts from the default, not from the choice made for the old one
    this.loadings.delete(id);
    this.persist();
    return { version };
  }
}

/** The value a secret reference names: the `secrets` seam when it is mounted, else the process environment (`secret:env:NAME`), as every plugin that reads one does. */
function secretResolver(ctx: Context): (reference: string) => Promise<string> {
  return async (reference) => {
    const seam = ctx.get("secrets")?.store as { resolve(ref: string, scope: { tenant: string; callerId: null }): Promise<string> } | undefined;
    if (seam !== undefined) {
      return await seam.resolve(reference, { tenant: ctx.get("tenant")?.tenant ?? "default", callerId: null });
    }
    const env = /^secret:env:(.+)$/.exec(reference);
    const value = env === null ? undefined : process.env[env[1] ?? ""];
    if (value === undefined || value === "") {
      throw new McpServerError(McpErrorCode.Invalid, `${reference} names nothing (no secrets seam is mounted: only secret:env: resolves)`);
    }
    return value;
  };
}

const text = (name: string, description: string, required: boolean): ICommandArgument => ({ name, description, required, type: CommandArgumentType.String });

const line = (view: McpServerView): string =>
  `${view.id} [${view.status}] ${view.transport} ${view.target}${view.status === McpStatus.Connected ? `, ${view.tools.length} tool(s)` : ""}${"error" in view ? `: ${view.error}` : ""}${view.origin === McpOrigin.Config ? "" : ` (${view.origin})`}`;

/**
 * Plugin `mcp-servers` (docs/MCP.md): declares the MCP servers of its options (and those a person connected before, from `stateDir`), connects them in
 * the background, and puts each one's tools in the `tools` registry as `<server>___<tool>`. The `mcp` service lets a person connect a server and
 * disconnect it, the commands `/mcp:list`, `/mcp:tools`, `/mcp:connect`, `/mcp:disconnect` and `/mcp:remove` do the same from a message, and the host's
 * `mcp.servers.*` methods do it from the settings screen. A server that cannot connect is `failed` with the reason (and `mcp/warned`); the others still run.
 */
export default definePlugin<IMcpServersOptions>({
  name: "mcp-servers",
  inject: ["tools", "commands"],
  capabilities: [PluginCapability.ContributeTools, PluginCapability.ContributeCommands],
  async apply(ctx, options) {
    const servers = new McpServers({
      registerTool: (id, entry) => ctx.tools.register(id, entry, ctx),
      resolveSecret: secretResolver(ctx),
      onChange: () => ctx.emit("mcp/changed"),
    });
    ctx.effect(() => () => void servers.dispose());
    const service = new McpService(ctx, servers, options.policy ?? {}, options.stateDir === undefined ? null : join(options.stateDir, "mcp-servers.json"));
    service.restore();
    for (const [id, option] of Object.entries(options.servers ?? {})) {
      service.declareExternal(specOf(id, McpServerOptionSchema.parse(option), McpOrigin.Config));
    }
    service.markLive();
    if (options.autoConnect !== false) {
      void servers.connectAll().then((failures) => {
        for (const failure of failures) {
          const [id = "", ...rest] = failure.message.split(": ");
          console.warn(`mcp server ${id} did not connect: ${rest.join(": ")}`);
          ctx.emit("mcp/warned", { id, message: rest.join(": ") });
        }
      });
    }

    const add = (name: string, description: string, args: readonly ICommandArgument[], work: (values: Readonly<Record<string, string | number | boolean>>) => Promise<string> | string, extra: Partial<ICommandEntry> = {}): void => {
      ctx.commands.register(
        name,
        {
          kind: CommandKind.Action,
          description,
          access: CommandAccess.Admin,
          requires: CommandRequires.Admin,
          origin: CommandOrigin.Plugin,
          arguments: args,
          name,
          handler: async (values): Promise<ICommandOutcome> => {
            try {
              return { ok: true, message: await work(values), effects: extra.access === CommandAccess.Read ? [] : ["mcp.changed"] };
            } catch (error) {
              return { ok: false, message: error instanceof McpServerError ? `${error.message} [${error.code}]` : error instanceof Error ? error.message : String(error) };
            }
          },
          ...extra,
        },
        ctx,
      );
    };
    const readOnly: Partial<ICommandEntry> = { access: CommandAccess.Read, requires: CommandRequires.View };
    const id = text("server", "The server's id", true);
    add("mcp:list", "List the MCP servers and whether they are connected", [], () => (servers.list().length === 0 ? "No MCP server is declared." : servers.list().map(line).join("\n")), readOnly);
    add("mcp:tools", "List the tools of the MCP servers (or of one)", [text("server", "The server's id", false)], (values) => {
      const shown = servers.list().filter((view) => values["server"] === undefined || view.id === values["server"]);
      return shown.flatMap((view) => view.tools.map((tool) => `${tool.name} [${tool.access}]${tool.description === "" ? "" : `: ${tool.description.split("\n")[0]}`}`)).join("\n") || "No tools: nothing is connected.";
    }, readOnly);
    add("mcp:connect", "Connect an MCP server: a declared one by its id, or a new one by URL (a token is the name of an environment variable, never the value)", [id, text("url", "The server's URL (for a new server)", false), text("token_env", "Environment variable that holds a bearer token", false)], async (values) => {
      const serverId = String(values["server"]);
      const url = values["url"];
      const tokenEnv = values["token_env"];
      const view =
        url === undefined
          ? await service.connect({ id: serverId })
          : await service.connect({ id: serverId, url: String(url), ...(tokenEnv === undefined ? {} : { headers: { Authorization: `Bearer secret:env:${String(tokenEnv)}` } }) });
      return `Connected ${view.id}: ${view.tools.length} tool(s).`;
    }, { confirm: true });
    add("mcp:disconnect", "Disconnect an MCP server (it stays declared)", [id], async (values) => `Disconnected ${(await service.disconnect(String(values["server"]))).id}.`);
    add("mcp:remove", "Forget an MCP server you connected", [id], async (values) => {
      await service.remove(String(values["server"]));
      return `Removed ${String(values["server"])}.`;
    });
    if (options.installTool !== false) {
      await registerRuntime(ctx, mcpInstallRuntime({ connectUrl: (input) => service.connect(input, { source: McpVersionSource.Tool }), connectCommand: (input) => service.connectCommand(input, { source: McpVersionSource.Tool }) }));
    }
  },
});
