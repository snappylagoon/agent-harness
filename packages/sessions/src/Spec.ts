import { z } from "zod";

import type { AiAgentMemory } from "@agent-harness/agent/Memory";
import {
  AiAgentConfigSchema,
  AiHarnessRegistry,
  AiAgentIdentitySchema,
  AiSkillSchema,
  type AiSkill,
  type IAiToolRuntime,
  ScreenedRuntime,
  type IAiRedactor,
} from "@agent-harness/agent";
import type { AiEventSink } from "@agent-harness/agent/events/Emitter";
import type { IAiMemoryStore } from "@agent-harness/core/Memory";
import { AiToolAccessSchema } from "@agent-harness/agent/tools/Contract";
import { MemoryTool } from "@agent-harness/agent/tools/Memory";
import { AiMockEntrySchema, MockToolRuntime, RedactToolRuntime, withAccess } from "@agent-harness/agent/tools/Overrides";
import { withOwnTools } from "@agent-harness/agent/tools/Own";
import { AiGrantedTools, union } from "@agent-harness/agent/tools/Union";
import type { AgentForOptions, BuiltAgent, IAgentSource } from "./Agents";
import { CodingSpecSchema } from "./Coding";
import { SessionRefused } from "./Errors";
import { memoryLookup } from "./MemoryLookup";
import type { Guard } from "./MemoryLookup";
import { MemoryAccessSpecSchema } from "./MemoryQuery";
import type { MemoryAccessSpec, MemorySearchHost } from "./MemoryQuery";
import { searchModesOf } from "./search/Modes";
import type { Session } from "./records/Session";
import type { SessionConfig } from "./records/Settings";
import type { SessionTurn } from "./records/Turn";
import type { ISessionUnitOfWork } from "./repositories/UnitOfWork";
import { SessionAgentSource, agentParts } from "./Runtime";
import type { AgentParts } from "./Runtime";

/**
 * `AgentSpec`: the agent as one turn runs it, given by the client with the turn; `SpecAgentSource` builds it.
 *
 * A client keeps its own catalog (versions, teams, access); the session layer never reads it. Instead the client hands the
 * whole definition with the turn (`StartTurnInput.agent`), it is stored on the turn's request, and the source builds the
 * `AiAgent` from it in whichever process executes the turn, so a turn runs and is explained (`snapshot.definition`) after
 * any later edit. A queued message, whose turn the queue makes, runs with the session's latest spec.
 *
 *     const spec = AgentSpecSchema.parse({ identity: {...}, revision: "v7", model: "bedrock-eu:...", instructions: "...",
 *       settings: ..., tools: { sources: ["github"], access: { jira___create_issue: "write" } }, skills: [...], mocks: {...} });
 *
 * Tools are the host's: `IToolSources.runtime(spec)` gives the runtime of the sources the spec names (MCP
 * servers; a runtime with no `IToolSources` refuses a spec that names one: `no_tool_source`); the source applies the
 * client's access classification over it (`withAccess`), the host's screen when the spec asks (`redactToolResults`:
 * `ScreenedRuntime` over the source's `redactor`; none, and the turn is refused), when the spec names fields to redact,
 * blanks them in live read answers (`RedactToolRuntime`, `redactToolFields`), and, when the spec has mocks, replays them
 * instead of calling anything (`MockToolRuntime`, outside the screen). Everything here is the client's vocabulary-free
 * contract: ids and revisions are opaque strings.
 *
 * An agent may reach its tenant's kept facts (`memoryAccess`: `MemoryAccessSpec`, the most it may see beyond its own
 * session): with `search`, it is offered `memory` (op `search`) (`tools/Memory.ts`), answered on the session side with the
 * session's tenant and owner (`MemoryLookup.ts`): directly in process, over `turn.lookup` from a runtime.
 *
 * An agent may name MCP servers by URL (`tools.mcp`: `AgentSpecMcp`, credentials by reference, a grant per server): the
 * runtime that runs the turn mounts them from the spec every turn, as the host (`IMcpEndpoints`) allows, so they are there
 * after a resume too. Their tools are given tools, never the agent's own: the enabled list, access, approvals and the
 * screen apply to them.
 *
 * A harness that runs its own loop is given its options here (`AgentParts.harnessOptions`): the spec's model, the turn's
 * working directory (the host's workspace, `SpecAgentSource({ workspace })`; none, the harness's own default), and for a turn
 * with a code sandbox (`codeSandbox`: `CodingSpec`) its coding built-ins. Its skills are written into the CLI's own skills
 * directory by the harness. A Standard agent's CLI has no built-ins: it reaches only the agent's tools.
 *
 * **On the wire** a spec is camelCase, as every record here. The one alias kept is the sandbox's name: `code_sandbox` (how a
 * Python-written spec stores it) and `coding` (before the rename) both read as `codeSandbox`. A field the Python left out
 * of a dump when unset (`auth`, `tools` of an MCP server, `accessReason`, `redactToolFields`, `memoryAccess`, `remembers`
 * while true) is left out of `agentSpecDump` too, so a runtime that does not know it reads the spec.
 */

export const AgentSpecIdentitySchema = z
  .strictObject({
    /** The client's: opaque. */
    id: z.string().min(1),
    name: z.string().min(1),
  })
  .readonly();

/**
 * How the runtime authenticates to a server, never with what: the spec is stored in the session database.
 *
 * | `kind` | The runtime sends |
 * |---|---|
 * | `none` | no credential |
 * | `secret_headers` | each of `AgentSpecMcp.headerRefs`, its value resolved by reference (`IMcpEndpoints.headers`) |
 * | `token_ref` | `Authorization: Bearer <token>`, read by reference when the server is mounted (`IMcpEndpoints.token`) |
 *
 * A `token_ref` token is a credential the client handed the session host with the turn, outside the spec (the
 * session-service: an ask's `credentials`, kept in its own store, `ref` rewritten to where).
 */
export const AgentSpecMcpAuthSchema = z
  .strictObject({
    kind: z.enum(["none", "secret_headers", "token_ref"]),
    /** token_ref: where the host finds the token. */
    ref: z.string().min(1).max(512).nullable().default(null),
  })
  .superRefine((auth, ctx) => {
    if ((auth.kind === "token_ref") !== (auth.ref !== null)) {
      ctx.addIssue({ code: "custom", message: "token_ref names where its token is, and only token_ref does" });
    }
  })
  .readonly();
export type AgentSpecMcpAuth = z.infer<typeof AgentSpecMcpAuthSchema>;

/**
 * An MCP server the client's agent reaches by URL, mounted by the runtime that runs the turn: supplied again with every
 * turn (and so after a resume), never kept by the runtime. A credential is a *reference* the host resolves
 * (`IMcpEndpoints.headers`, `.token`), never the secret: the spec is stored in the session database.
 *
 * Its tools keep the names the server lists them by, and are tools the agent was given: the enabled list, the access,
 * approvals and the screen apply to them. `tools` is the grant on this server (none: all it serves), checked again by the
 * runtime on listing and on every call, whatever the server lists. `auth` and `tools` are left out of a dump when unset,
 * so a spec without them reads anywhere.
 */
export const AgentSpecMcpSchema = z
  .strictObject({
    /** The tools' source. */
    name: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[a-z][a-z0-9_-]*$/),
    url: z
      .string()
      .min(1)
      .regex(/^https?:\/\//),
    /** Header name -> where its value is (a secret's name). */
    headerRefs: z.record(z.string(), z.string()).default(() => ({})),
    /** None: `secret_headers` when there are header references, else `none`. */
    auth: AgentSpecMcpAuthSchema.optional(),
    tools: z.array(z.string()).readonly().optional(),
  })
  .superRefine((mcp, ctx) => {
    const kind = agentSpecMcpAuthKind(mcp);
    const headers = Object.keys(mcp.headerRefs).length;
    if (kind === "secret_headers" && headers === 0) {
      ctx.addIssue({
        code: "custom",
        message: `${mcp.name}: secret_headers names at least one header and where its value is`,
      });
    }
    if (kind !== "secret_headers" && headers > 0) {
      ctx.addIssue({ code: "custom", message: `${mcp.name}: only secret_headers sends headers by reference` });
    }
    if (mcp.tools !== undefined && new Set(mcp.tools).size !== mcp.tools.length) {
      ctx.addIssue({ code: "custom", message: `${mcp.name}: a tool is granted once` });
    }
  })
  .readonly();
export type AgentSpecMcp = z.infer<typeof AgentSpecMcpSchema>;

/** How the server is authenticated: its `auth.kind`, else `secret_headers` when it has header references, else `none`. */
export function agentSpecMcpAuthKind(mcp: { auth?: AgentSpecMcpAuth | undefined; headerRefs: Readonly<Record<string, string>> }): string {
  if (mcp.auth !== undefined) {
    return mcp.auth.kind;
  }
  return Object.keys(mcp.headerRefs).length > 0 ? "secret_headers" : "none";
}

export const AgentSpecToolsSchema = z
  .strictObject({
    /** Names the host is configured with (`IToolSources`). */
    sources: z
      .array(z.string())
      .readonly()
      .default(() => []),
    /** The client's classification, by tool name. */
    access: z.record(z.string(), AiToolAccessSchema).default(() => ({})),
    /**
     * Why the client could not classify a tool (`unknown`), by tool name: `catalog_unavailable`, `unclassified` ...; told to
     * the person asked (`tool.approval_requested`). Left out of a dump when empty, so a spec without one reads anywhere.
     */
    accessReason: z.record(z.string(), z.string()).default(() => ({})),
    /** MCP servers by URL, mounted beside the sources (`IMcpEndpoints`). */
    mcp: z
      .array(AgentSpecMcpSchema)
      .readonly()
      .default(() => []),
  })
  .superRefine((tools, ctx) => {
    const names = tools.mcp.map((endpoint) => endpoint.name);
    if (names.length !== new Set(names).size) {
      ctx.addIssue({ code: "custom", message: "each MCP server has a name of its own" });
    }
  })
  .readonly();

export const AgentSpecSkillSchema = z
  .strictObject({
    name: z.string().min(1),
    description: z.string().default(""),
    /** Literal text: a `$` is the text's, never a placeholder. */
    body: z.string(),
    /** Path -> content: the code sandbox's, and a CLI's skills folder. */
    files: z.record(z.string(), z.string()).default(() => ({})),
    /** As Strands' `AgentSkills`: listed, loaded when asked. */
    loading: z.enum(["inline", "on_demand"]).default("on_demand"),
    /** Its directory under `skills/` in the sandbox; the name when unset. */
    directory: z.string().nullable().default(null),
  })
  .readonly();
export type AgentSpecSkill = z.infer<typeof AgentSpecSkillSchema>;

/** The skill the loop is given for a spec's. */
export function agentSpecSkillSkill(skill: AgentSpecSkill): AiSkill {
  return AiSkillSchema.parse({
    name: skill.name,
    description: skill.description,
    template: skill.body.replaceAll("$", "$$$$"),
    directory: `skills/${skill.directory !== null && skill.directory !== "" ? skill.directory : skill.name}`,
    loading: skill.loading,
    files: { ...skill.files },
  });
}

export const AgentSpecMemorySchema = z
  .strictObject({
    /** Whose memory: the client's choice (an agent's, a person's), opaque here. */
    key: z.string().min(1),
    limit: z.number().int().min(1).max(50).default(5),
  })
  .readonly();

/** What this agent-kit builds; a spec of another version is refused, never guessed at. */
export const SPEC_VERSION = 1;

/** The sandbox's old names (`code_sandbox` as a Python-written spec stores it, `coding` before the rename). */
function withCodeSandboxAlias(data: unknown): unknown {
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    return data;
  }
  const spec = { ...(data as Record<string, unknown>) };
  for (const alias of ["code_sandbox", "coding"]) {
    if (alias in spec) {
      if (spec["codeSandbox"] === undefined || spec["codeSandbox"] === null) {
        spec["codeSandbox"] = spec[alias];
      }
      delete spec[alias];
    }
  }
  return spec;
}

export const AgentSpecSchema = z
  .preprocess(
    withCodeSandboxAlias,
    z.strictObject({
      version: z.literal(SPEC_VERSION).default(SPEC_VERSION),
      identity: AgentSpecIdentitySchema,
      /** The client's revision of the agent: kept as the turn's `agentRevision`. */
      revision: z.string().nullable().default(null),
      /** An address the client resolves: `provider:model`. */
      model: z.string().min(1),
      instructions: z.string().nullable().default(null),
      /** Budget, grant, approvals ... */
      settings: AiAgentConfigSchema.nullable().default(null),
      tools: AgentSpecToolsSchema.default(() => AgentSpecToolsSchema.parse({})),
      skills: z
        .array(AgentSpecSkillSchema)
        .readonly()
        .default(() => []),
      /** Tool -> its answers, in order (an output, or an entry with `isError` and a name); mock-only when set. */
      mocks: z
        .record(z.string(), z.array(z.union([z.string(), AiMockEntrySchema])).readonly())
        .default(() => ({})),
      /** The host's screen (`IAiRedactor`) on every tool result before the model reads it. */
      redactToolResults: z.boolean().default(false),
      /**
       * Live answers of these tools (names or glob patterns) with these JSON keys set to null before the model reads them
       * (`RedactToolRuntime`): read tools only. Left out of a dump when empty, so a runtime that does not know it reads the
       * spec.
       */
      redactToolFields: z.record(z.string(), z.array(z.string()).readonly()).default(() => ({})),
      /** The harness of a spec that runs on its own; the type's `runtime.harness` wins over it when it names one. None: `internal`. */
      harness: z.string().nullable().default(null),
      /** Recalled into each turn's message, saved after (the host's `memory` store). */
      memory: AgentSpecMemorySchema.nullable().default(null),
      /**
       * A turn with a code sandbox: its workspace, outputs, result schema and sink (`Coding.ts`); `coding` is the name a spec
       * stored before the rename has, read while those sessions are kept.
       */
      codeSandbox: CodingSpecSchema.nullable().default(null),
      /**
       * What the agent may reach of its tenant's kept facts; left out of a dump when none, so a runtime that does not know
       * it reads the spec.
       */
      memoryAccess: MemoryAccessSpecSchema.nullable().default(null),
      /**
       * False: the client turned memory off for this turn (its own switch): it recalls nothing (not even its own session's
       * facts), keeps no fact after it, is offered no `memory` (op `search`) and gets no `memory` key, whatever its session type's
       * `operations.memory` says (`SettingsLadder.withoutMemory`, applied by `TurnRunner.executeClaimed`). Left out of a dump
       * while true, so a spec that does not turn memory off reads as it did before.
       */
      remembers: z.boolean().default(true),
    }),
  )
  .readonly();
export type AgentSpec = z.infer<typeof AgentSpecSchema>;

/** `memoryAccess`, unless the turn remembers nothing (`remembers`): what offers `memory` (op `search`). */
export function agentSpecReachableMemory(spec: AgentSpec): MemoryAccessSpec | null {
  return spec.remembers ? spec.memoryAccess : null;
}

function plain(value: unknown): unknown {
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (Array.isArray(value)) {
    return value.map(plain);
  }
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, item]) => item !== null && item !== undefined)
        .map(([key, item]) => [key, plain(item)]),
    );
  }
  return value;
}

/**
 * The spec as JSON for storage and for the turn's `snapshot.definition` (`model_dump(mode="json", exclude_none=True)`): no
 * null, and what the Python left out of a dump when unset left out too.
 */
export function agentSpecDump(spec: AgentSpec): Record<string, unknown> {
  const dump = plain(spec) as Record<string, unknown>;
  const tools = dump["tools"] as Record<string, unknown> | undefined;
  if (tools !== undefined && Object.keys((tools["accessReason"] ?? {}) as object).length === 0) {
    delete tools["accessReason"];
  }
  if (Object.keys((dump["redactToolFields"] ?? {}) as object).length === 0) {
    delete dump["redactToolFields"];
  }
  if (dump["remembers"] === true) {
    delete dump["remembers"];
  }
  return dump;
}

export interface IToolSources {
  /**
   * The runtime of the sources `spec.tools.sources` names, screened when `spec.redactToolResults`; null when the host has
   * none of them.
   */
  runtime(spec: AgentSpec): Promise<IAiToolRuntime | null>;
}

/**
 * The host's say over the MCP servers a spec names by URL: which it may reach (the runtime's network and policy, so a client
 * cannot point a runtime at the metadata service), the headers' values by reference, and, for `token_ref`, the token the
 * client wrote for the turn (a host that cannot read one refuses a spec that names one: `mcp_auth_unsupported`).
 */
export interface IMcpEndpoints {
  allows(url: string): boolean;
  headers(refs: Readonly<Record<string, string>>): Promise<Record<string, string>>;
  token?(ref: string): Promise<string>;
}

/** Where a turn's request keeps its spec (`TurnRequest.agent`). */
export const SPEC = "agent";

export function specOf(turn: SessionTurn | null | undefined): AgentSpec | null {
  const given = turn !== null && turn !== undefined ? (turn.request ?? {})[SPEC] : null;
  if (given === null || given === undefined || given === "" || (typeof given === "object" && Object.keys(given).length === 0)) {
    return null;
  }
  return AgentSpecSchema.parse(given);
}

/** The session's latest spec on its active timeline: what a queued message, whose turn names none, runs with. */
export async function latestSpec(uow: ISessionUnitOfWork, session: Session): Promise<AgentSpec | null> {
  if (session.activeTimelineId === null) {
    return null;
  }
  const turns = [...(await uow.turns.onTimeline(session.activeTimelineId))].reverse();
  for (const turn of turns) {
    const spec = specOf(turn);
    if (spec !== null) {
      return spec;
    }
  }
  return null;
}

/** A commit sink that also says how to read the store in turn with the journal's writes (`SessionJournal.reading`). */
export type ReadingSink = AiEventSink & { readonly reading: Guard };

/** `sink` with the journal's `reading` attached, which `SpecAgentSource` hands the `memory` (op `search`) lookup as its guard. */
export function withReading(sink: AiEventSink, reading: Guard): ReadingSink {
  const guarded = ((event) => sink(event)) as AiEventSink;
  return Object.assign(guarded, { reading });
}

export type SpecAgentSourceOptions = {
  /** None: a runtime refuses a spec that names a source (`no_tool_source`). */
  readonly tools?: IToolSources | null;
  /** None: agent-kit's default client, by the spec's address. */
  readonly client?: unknown;
  readonly harnesses?: AiHarnessRegistry | null;
  /** More `AiAgent` arguments the host adds to every agent (a clock, ids). */
  readonly agent?: Readonly<Record<string, unknown>>;
  /** The host's screen, for a spec that asks for `redactToolResults`. */
  readonly redactor?: IAiRedactor | null;
  /** The host's long memory, for a spec that names a key. */
  readonly memory?: IAiMemoryStore | null;
  /** The turn's working directory, for a harness that runs in one. */
  readonly workspace?: string | null;
  /** A runtime's: the spec's MCP servers by URL; none, a spec that names one is refused. */
  readonly mcp?: IMcpEndpoints | null;
  /** A turn's `memory` (op `search`): its model and timeout; none, full text. */
  readonly memorySearch?: MemorySearchHost | null;
};

/**
 * The agent of the turn in flight, from the spec it was started with. Built per unit of work: it reads the turn through the
 * unit's own repositories, so it sees the turn the unit just claimed.
 */
export class SpecAgentSource implements IAgentSource {
  private readonly options: SpecAgentSourceOptions;

  /** `uow` null: a runtime, which builds from the dispatched spec and reads no store. */
  constructor(
    private readonly uow: ISessionUnitOfWork | null,
    options: SpecAgentSourceOptions = {},
  ) {
    this.options = options;
  }

  async agentFor(session: Session, config: SessionConfig, options: AgentForOptions): Promise<BuiltAgent> {
    if (this.uow === null) {
      throw new SessionRefused("no_store", "this source reads no store: build from the spec (`parts`)");
    }
    const spec = specOf(await this.uow.turns.current(session.id)) ?? (await latestSpec(this.uow, session));
    if (spec === null) {
      throw new SessionRefused("no_agent_spec", `session ${session.id} has no agent spec to run its turn with`);
    }
    let parts = await this.parts(spec);
    const access = agentSpecReachableMemory(spec);
    // in process, the tool reads the store itself
    if (access !== null && access.search) {
      const reading = (options.commit as Partial<ReadingSink>).reading;
      const lookup = memoryLookup(this.uow, session, access, this.options.memorySearch ?? null, {
        guard: reading ?? null,
      });
      const tools = withOwnTools(parts.agent["tools"] as IAiToolRuntime | null | undefined, new MemoryTool(lookup, { modes: searchModesOf(this.options.memorySearch?.embedding) }));
      parts = { ...parts, agent: { ...parts.agent, tools } };
    }
    const source = new SessionAgentSource(() => parts, this.options.harnesses ?? null);
    return source.agentFor(session, config, options);
  }

  async parts(spec: AgentSpec): Promise<AgentParts> {
    let tools: IAiToolRuntime | null = null;
    // a runtime's, as `mounted` is
    if (spec.tools.sources.length > 0 && (this.options.tools ?? null) === null && this.uow === null) {
      // fail closed, as a screen is: an agent that names its tools never runs without them (until `sources` goes)
      throw new SessionRefused(
        "no_tool_source",
        `this host serves no tool source, and the session names ${spec.tools.sources.join(", ")}`,
      );
    }
    if ((this.options.tools ?? null) !== null && spec.tools.sources.length > 0) {
      tools = (await this.options.tools?.runtime(spec)) ?? null;
    }
    // a runtime's: the session side never calls a tool
    if (spec.tools.mcp.length > 0 && this.uow === null) {
      // given tools, never the agent's own
      tools = union(tools, ...(await this.mounted(spec.tools.mcp)));
    }
    const redactor = this.options.redactor ?? null;
    if (tools !== null) {
      tools = withAccess(tools, spec.tools.access, spec.tools.accessReason);
      if (spec.redactToolResults) {
        // fail closed: a spec that asks for a screen never runs without one
        if (redactor === null) {
          throw new SessionRefused("no_redactor", "the session's tool results must be screened, and this host has no screen");
        }
        tools = new ScreenedRuntime(tools, redactor);
      }
    }
    if (Object.keys(spec.redactToolFields).length > 0 && tools !== null) {
      tools = new RedactToolRuntime(tools, spec.redactToolFields);
    }
    if (Object.keys(spec.mocks).length > 0) {
      tools = new MockToolRuntime(tools, spec.mocks);
    }
    const given: Record<string, unknown> = { ...this.options.agent, model: spec.model };
    if (spec.instructions !== null) {
      given["instructions"] = spec.instructions;
    }
    if (spec.settings !== null) {
      given["settings"] = spec.settings;
    }
    const skills = spec.skills.map((skill) => agentSpecSkillSkill(skill));
    if (skills.length > 0) {
      given["skills"] = skills;
    }
    const store = this.options.memory ?? null;
    if (spec.memory !== null && spec.remembers && store !== null) {
      const memory: AiAgentMemory = { store, key: spec.memory.key, limit: spec.memory.limit };
      given["memory"] = memory;
    }
    if (tools !== null) {
      given["tools"] = tools;
    }
    return agentParts({
      identity: AiAgentIdentitySchema.parse({ id: spec.identity.id, name: spec.identity.name }),
      client: this.options.client ?? null,
      agent: given,
      harness: spec.harness,
      harnessOptions: this.harnessOptions(spec),
      revision: spec.revision,
      definition: agentSpecDump(spec),
    });
  }

  private async mounted(endpoints: readonly AgentSpecMcp[]): Promise<IAiToolRuntime[]> {
    const mcp = this.options.mcp ?? null;
    // fail closed, as a screen is: a host that did not say which URLs it reaches reaches none
    if (mcp === null) {
      throw new SessionRefused("no_mcp_endpoints", "this host reaches no MCP server by URL, and the session names some");
    }
    // here, not at the top: the MCP client is a heavy import which every process that runs a turn loads and a client of the
    // session-service (that only builds and reads specs) does not
    const { McpRuntime } = await import("@agent-harness/agent/tools/Mcp");
    const { http } = await import("@agent-harness/agent/tools/Transports");

    const mounted: IAiToolRuntime[] = [];
    for (const endpoint of endpoints) {
      if (!mcp.allows(endpoint.url)) {
        throw new SessionRefused("mcp_not_allowed", `this host does not reach the MCP server '${endpoint.name}'`);
      }
      const headers: Record<string, string> =
        Object.keys(endpoint.headerRefs).length > 0 ? { ...(await mcp.headers(endpoint.headerRefs)) } : {};
      if (endpoint.auth !== undefined && endpoint.auth.kind === "token_ref") {
        const read = mcp.token;
        // fail closed: a credential this host cannot read is never skipped
        if (read === undefined) {
          throw new SessionRefused(
            "mcp_auth_unsupported",
            `this host reads no token for the MCP server '${endpoint.name}'`,
          );
        }
        let token: string;
        try {
          token = await read.call(mcp, endpoint.auth.ref as string);
        } catch (error) {
          // missing, expired, unreadable: the turn is refused, in words
          throw new SessionRefused(
            "mcp_token_unavailable",
            `the token for the MCP server '${endpoint.name}': ${error instanceof Error ? error.message : String(error)}`,
          );
        }
        headers["Authorization"] = `Bearer ${token}`;
      }
      let runtime: IAiToolRuntime = new McpRuntime(endpoint.name, http(endpoint.url, { headers }));
      if (endpoint.tools !== undefined) {
        runtime = new AiGrantedTools(runtime, endpoint.tools);
      }
      mounted.push(runtime);
    }
    return mounted;
  }

  /**
   * What a harness that runs its own loop is built with: the spec's model, the turn's directory, and for a coding turn with
   * a code sandbox its coding built-ins (`coding`). Our own graph ignores them.
   */
  harnessOptions(spec: AgentSpec): Record<string, unknown> {
    const options: Record<string, unknown> = { model: spec.model };
    if (this.options.workspace !== undefined && this.options.workspace !== null) {
      options["cwd"] = this.options.workspace;
    }
    if (spec.codeSandbox !== null) {
      options["coding"] = true;
    }
    return options;
  }
}

