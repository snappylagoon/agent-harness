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


export const AgentSpecIdentitySchema = z
  .strictObject({
    id: z.string().min(1),
    name: z.string().min(1),
  })
  .readonly();

export const AgentSpecMcpAuthSchema = z
  .strictObject({
    kind: z.enum(["none", "secret_headers", "token_ref"]),
    ref: z.string().min(1).max(512).nullable().default(null),
  })
  .superRefine((auth, ctx) => {
    if ((auth.kind === "token_ref") !== (auth.ref !== null)) {
      ctx.addIssue({ code: "custom", message: "token_ref names where its token is, and only token_ref does" });
    }
  })
  .readonly();
export type AgentSpecMcpAuth = z.infer<typeof AgentSpecMcpAuthSchema>;

export const AgentSpecMcpSchema = z
  .strictObject({
    name: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[a-z][a-z0-9_-]*$/),
    url: z
      .string()
      .min(1)
      .regex(/^https?:\/\//),
    headerRefs: z.record(z.string(), z.string()).default(() => ({})),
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

export function agentSpecMcpAuthKind(mcp: { auth?: AgentSpecMcpAuth | undefined; headerRefs: Readonly<Record<string, string>> }): string {
  if (mcp.auth !== undefined) {
    return mcp.auth.kind;
  }
  return Object.keys(mcp.headerRefs).length > 0 ? "secret_headers" : "none";
}

export const AgentSpecToolsSchema = z
  .strictObject({
    sources: z
      .array(z.string())
      .readonly()
      .default(() => []),
    access: z.record(z.string(), AiToolAccessSchema).default(() => ({})),
    accessReason: z.record(z.string(), z.string()).default(() => ({})),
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
    body: z.string(),
    files: z.record(z.string(), z.string()).default(() => ({})),
    loading: z.enum(["inline", "on_demand"]).default("on_demand"),
    directory: z.string().nullable().default(null),
  })
  .readonly();
export type AgentSpecSkill = z.infer<typeof AgentSpecSkillSchema>;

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
    key: z.string().min(1),
    limit: z.number().int().min(1).max(50).default(5),
  })
  .readonly();

export const SPEC_VERSION = 1;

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
      revision: z.string().nullable().default(null),
      model: z.string().min(1),
      instructions: z.string().nullable().default(null),
      settings: AiAgentConfigSchema.nullable().default(null),
      tools: AgentSpecToolsSchema.default(() => AgentSpecToolsSchema.parse({})),
      skills: z
        .array(AgentSpecSkillSchema)
        .readonly()
        .default(() => []),
      mocks: z
        .record(z.string(), z.array(z.union([z.string(), AiMockEntrySchema])).readonly())
        .default(() => ({})),
      redactToolResults: z.boolean().default(false),
      redactToolFields: z.record(z.string(), z.array(z.string()).readonly()).default(() => ({})),
      harness: z.string().nullable().default(null),
      memory: AgentSpecMemorySchema.nullable().default(null),
      codeSandbox: CodingSpecSchema.nullable().default(null),
      memoryAccess: MemoryAccessSpecSchema.nullable().default(null),
      remembers: z.boolean().default(true),
    }),
  )
  .readonly();
export type AgentSpec = z.infer<typeof AgentSpecSchema>;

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
  runtime(spec: AgentSpec): Promise<IAiToolRuntime | null>;
}

export interface IMcpEndpoints {
  allows(url: string): boolean;
  headers(refs: Readonly<Record<string, string>>): Promise<Record<string, string>>;
  token?(ref: string): Promise<string>;
}

export const SPEC = "agent";

export function specOf(turn: SessionTurn | null | undefined): AgentSpec | null {
  const given = turn !== null && turn !== undefined ? (turn.request ?? {})[SPEC] : null;
  if (given === null || given === undefined || given === "" || (typeof given === "object" && Object.keys(given).length === 0)) {
    return null;
  }
  return AgentSpecSchema.parse(given);
}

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

export type ReadingSink = AiEventSink & { readonly reading: Guard };

export function withReading(sink: AiEventSink, reading: Guard): ReadingSink {
  const guarded = ((event) => sink(event)) as AiEventSink;
  return Object.assign(guarded, { reading });
}

export type SpecAgentSourceOptions = {
  readonly tools?: IToolSources | null;
  readonly client?: unknown;
  readonly harnesses?: AiHarnessRegistry | null;
  readonly agent?: Readonly<Record<string, unknown>>;
  readonly redactor?: IAiRedactor | null;
  readonly memory?: IAiMemoryStore | null;
  readonly workspace?: string | null;
  readonly mcp?: IMcpEndpoints | null;
  readonly memorySearch?: MemorySearchHost | null;
};

export class SpecAgentSource implements IAgentSource {
  private readonly options: SpecAgentSourceOptions;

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
    if (spec.tools.sources.length > 0 && (this.options.tools ?? null) === null && this.uow === null) {
      throw new SessionRefused(
        "no_tool_source",
        `this host serves no tool source, and the session names ${spec.tools.sources.join(", ")}`,
      );
    }
    if ((this.options.tools ?? null) !== null && spec.tools.sources.length > 0) {
      tools = (await this.options.tools?.runtime(spec)) ?? null;
    }
    if (spec.tools.mcp.length > 0 && this.uow === null) {
      tools = union(tools, ...(await this.mounted(spec.tools.mcp)));
    }
    const redactor = this.options.redactor ?? null;
    if (tools !== null) {
      tools = withAccess(tools, spec.tools.access, spec.tools.accessReason);
      if (spec.redactToolResults) {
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
    if (mcp === null) {
      throw new SessionRefused("no_mcp_endpoints", "this host reaches no MCP server by URL, and the session names some");
    }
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

