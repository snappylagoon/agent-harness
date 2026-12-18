import { dirname, join, resolve } from "node:path";

import { SCRIPT_TOOL_NAMES, SCRIPT_TOOL_PREFIX } from "@agent-harness/core";
import { HookDecisionKind, HookEvent, HookKind, SCRIPT_TOOL_TRUST } from "@agent-harness/agent";
import type { IScriptToolsService, ISkillWriterService, ScriptToolListing, ScriptToolTrust } from "@agent-harness/agent";
import { definePlugin, PluginCapability, registerHook, registerTurnTools } from "@agent-harness/kernel";
import { Service } from "@deepseek-ai/cordis";

import { SCRIPT_TOOL_GATE_MATCHER, scriptToolDecision } from "./Gate";
import { MAX_EXPOSED_NAME, buildScriptTurnTools } from "./Exposure";
import { scriptTurnToolsFactory } from "./TurnToolsEntry";
import { executeTool, schemaProblem } from "./Execute";
import type { IExecuteDeps, RunScript } from "./Execute";
import { SKILL_NAME_RULE, ToolManifestSchema, TOOL_ACCESS, TOOL_INTERPRETERS } from "./Manifest";
import { ToolScope, listTools } from "./Scopes";
import type { IToolEntry, IToolRoots } from "./Scopes";
import { createTool, deleteTool, relinkTool, updateTool } from "./Store";
import type { IToolInput } from "./Store";
import { lifecycleOf, setDisabled } from "./State";
import { ToolTrust, TrustVerdict } from "./Trust";
import type { IToolCall } from "@agent-harness/kernel";

/**
 * Plugin `script-tools`: the tools the model writes as a script plus a manifest (docs/SCRIPT_TOOLS.md).
 *
 * Three fixed tools, usable in the turn that writes them: `tool_read` (ops `list`, `get`; read), `tool_write` (ops `create`, `update`, `disable`, `enable`, `delete`;
 * write, a person approves every call) and `tool_run` (`name`, `args`; access read with approval `call`: asked before every call, for that call only, so no
 * session-long yes can ever cover another script). And the service `script-tools`, whose `turnTools` offers every active tool as `script___<name>` from the next turn.
 */

declare module "@deepseek-ai/cordis" {
  interface Context {
    /** The script tools service (this plugin mounts it): what the host and the skills plugin read. Absent when the plugin is not mounted. */
    "script-tools": IScriptToolsService;
  }
  interface Events {
    /** A script tool was created, updated, disabled, enabled or deleted (the plugin's own fact, not a bus event). */
    "script-tools/changed"(change: IScriptToolsChange): void;
  }
}

export interface IScriptToolsChange {
  readonly op: string;
  readonly name: string;
  readonly scope: ToolScope;
}

export interface IScriptToolsOptions {
  /** The user scope folder (a `tools` folder of the app data). */
  readonly userDir: string;
  /** The per-machine trust file. */
  readonly trustFile: string;
  /** The runner's own folder (default: `tool-runs` beside the trust file). */
  readonly dataDir?: string;
  /** A fixed project root for every session (default: the working folder of the session of the call). */
  readonly projectRoot?: string | null;
  /** Runs a script (default: `@agent-harness/script-runner`). Tests give a fake. */
  readonly runner?: RunScript;
}

type Input = Readonly<Record<string, unknown>>;

const str = (input: Input, key: string): string => (typeof input[key] === "string" ? (input[key] as string).trim() : "");
const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));
const json = (value: unknown): string => JSON.stringify(value, null, 2);
const SCOPES: readonly string[] = [ToolScope.user, ToolScope.project];
const READ_OPS = ["list", "get"] as const;
const WRITE_OPS = ["create", "update", "disable", "enable", "delete"] as const;
/** The suffix after the entry of a manifest the model need not name: the file a language has by default. */
const DEFAULT_ENTRY = { [TOOL_INTERPRETERS.bash]: "run.sh", [TOOL_INTERPRETERS.python]: "run.py", [TOOL_INTERPRETERS.typescript]: "run.ts" } as const;

const MANIFEST_INPUT = ToolManifestSchema.omit({ sha256: true, version: true, created_at: true });

class ScriptToolsService extends Service implements IScriptToolsService {
  constructor(
    ctx: ConstructorParameters<typeof Service>[0],
    private readonly impl: {
      turnTools(sessionId: string): ReturnType<IScriptToolsService["turnTools"]>;
      trustOf(name: string, projectRoot: string | null): ScriptToolTrust;
      rootOf(conversationId: string | null): string | null;
      list: NonNullable<IScriptToolsService["list"]>;
      createTools: NonNullable<IScriptToolsService["createTools"]>;
      deleteTools: NonNullable<IScriptToolsService["deleteTools"]>;
      unlinkSkill: NonNullable<IScriptToolsService["unlinkSkill"]>;
    },
  ) {
    super(ctx, "script-tools");
  }
  turnTools(session: { readonly id: string }): ReturnType<IScriptToolsService["turnTools"]> {
    return this.impl.turnTools(session.id);
  }
  trustOf(name: string, projectRoot: string | null): ScriptToolTrust {
    return this.impl.trustOf(name, projectRoot);
  }
  projectRootOf(sessionId: string): string | null {
    return this.impl.rootOf(sessionId.replaceAll("-", ""));
  }
  list(projectRoot: string | null): ReturnType<NonNullable<IScriptToolsService["list"]>> {
    return this.impl.list(projectRoot);
  }
  createTools(...args: Parameters<NonNullable<IScriptToolsService["createTools"]>>): Promise<string[]> {
    return this.impl.createTools(...args);
  }
  deleteTools(...args: Parameters<NonNullable<IScriptToolsService["deleteTools"]>>): Promise<void> {
    return this.impl.deleteTools(...args);
  }
  unlinkSkill(...args: Parameters<NonNullable<IScriptToolsService["unlinkSkill"]>>): Promise<string[]> {
    return this.impl.unlinkSkill(...args);
  }
}

/** The local id of the gate hook; the registry id is `plugin:<row>:script_tool_gate`. */
export const SCRIPT_TOOL_GATE_HOOK_ID = "script_tool_gate";

export default definePlugin<IScriptToolsOptions>({
  name: "script-tools",
  inject: ["tools", "hooks", "turnTools"],
  capabilities: [PluginCapability.ContributeTools, PluginCapability.HooksGate, PluginCapability.TurnTools],
  apply(ctx, options) {
    const userDir = resolve(options.userDir);
    const trust = new ToolTrust(options.trustFile);
    const dataDir = resolve(options.dataDir ?? join(dirname(resolve(options.trustFile)), "tool-runs"));
    const deps: IExecuteDeps = { dataDir, trust, ...(options.runner === undefined ? {} : { runner: options.runner }) };

    /** The working folder of a conversation: what the file tools report as theirs. Null when no tool says. */
    const sessionFolder = (conversationId: string | null): string | null => {
      if (conversationId === null) {
        return null;
      }
      for (const id of ctx.tools.ids()) {
        const workspace = ctx.tools.get(id)?.workspace;
        if (workspace !== undefined) {
          try {
            return workspace({ conversationId });
          } catch {
            // a tool that cannot say its folder: ask the next
          }
        }
      }
      return null;
    };
    const rootOf = (conversationId: string | null): string | null => (options.projectRoot !== undefined ? options.projectRoot : sessionFolder(conversationId));
    const rootsOf = (conversationId: string | null): IToolRoots => ({ userDir, projectRoot: rootOf(conversationId) });
    const trustOf = (name: string, projectRoot: string | null): ScriptToolTrust => {
      const entry = listTools({ userDir, projectRoot }).tools.find((each) => each.name === name);
      if (entry?.tool === undefined || entry.tool === null) {
        return SCRIPT_TOOL_TRUST.unknown;
      }
      return trust.trustOf(entry.scope, projectRoot, name, entry.tool.manifest.sha256) === TrustVerdict.trusted ? SCRIPT_TOOL_TRUST.trusted : SCRIPT_TOOL_TRUST.needsApproval;
    };
    const conversationOf = (call: IToolCall | undefined): string | null => (typeof call?.extras?.["conversationId"] === "string" ? call.extras["conversationId"] : null);

    /** Names a script tool cannot take: every registered tool (a hyphen for an underscore) and the three fixed ones. A name has no underscore, so it never reads as `<server>___<tool>`. */
    const reserved = (): string[] => [...ctx.tools.ids(), ...Object.values(SCRIPT_TOOL_NAMES)].map((id) => id.replaceAll("_", "-"));
    const nameRefusal = (name: string): string | null => {
      if (name.length > MAX_EXPOSED_NAME) {
        return `"${name}" is too long: a tool name with the prefix ${SCRIPT_TOOL_PREFIX} is at most 64 characters, so at most ${MAX_EXPOSED_NAME}`;
      }
      return reserved().includes(name) ? `"${name}" collides with the name of a built-in or MCP tool` : null;
    };

    const scopeOf = (input: Input): ToolScope => {
      const given = str(input, "scope") || ToolScope.user;
      if (!SCOPES.includes(given)) {
        throw new Error(`scope is "user" or "project", not "${given}"`);
      }
      return given as ToolScope;
    };
    const find = (input: Input, call: IToolCall | undefined): { entry: IToolEntry; roots: IToolRoots } => {
      const name = str(input, "name");
      const roots = rootsOf(conversationOf(call));
      const scope = str(input, "scope");
      const entry = listTools(roots).tools.find((each) => each.name === name && (scope === "" || each.scope === scope));
      if (entry === undefined) {
        throw new Error(`no tool named "${name}" exists${scope === "" ? "" : ` in the ${scope} scope`}`);
      }
      return { entry, roots };
    };
    const changed = (op: string, name: string, scope: ToolScope): void => ctx.emit("script-tools/changed", { op, name, scope });

    const summary = (entry: IToolEntry, roots: IToolRoots): Record<string, unknown> => {
      const state = lifecycleOf(entry);
      if (entry.tool === null) {
        return { name: entry.name, scope: entry.scope, state: state.kind, error: entry.error };
      }
      const { manifest } = entry.tool;
      return {
        name: entry.name,
        scope: entry.scope,
        state: state.kind,
        description: manifest.description,
        interpreter: manifest.interpreter,
        access: manifest.permissions.access,
        version: manifest.version,
        trust: trust.trustOf(entry.scope, roots.projectRoot, entry.name, manifest.sha256),
      };
    };

    const listOp = async (input: Input, call?: IToolCall): Promise<string> => {
      const roots = rootsOf(conversationOf(call));
      const listing = listTools(roots);
      return json({ tools: listing.tools.map((entry) => summary(entry, roots)), warnings: listing.warnings, project_scope: roots.projectRoot !== null });
    };
    const getOp = async (input: Input, call?: IToolCall): Promise<string> => {
      const { entry, roots } = find(input, call);
      if (entry.tool === null) {
        return json(summary(entry, roots));
      }
      return json({ ...summary(entry, roots), manifest: entry.tool.manifest, source: entry.tool.entryText });
    };

    const buildInput = (input: Input, author: string): IToolInput => {
      const given = typeof input["manifest"] === "object" && input["manifest"] !== null && !Array.isArray(input["manifest"]) ? (input["manifest"] as Record<string, unknown>) : {};
      const interpreter = given["interpreter"] as keyof typeof DEFAULT_ENTRY;
      const parsed = MANIFEST_INPUT.safeParse({ entry: DEFAULT_ENTRY[interpreter], ...given, name: str(input, "name"), created_by: author });
      if (!parsed.success) {
        throw new Error(`the manifest is not valid: ${parsed.error.issues.map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`).join("; ")}`);
      }
      const source = input["source"];
      if (typeof source !== "string" || source === "") {
        throw new Error("`source` is the text of the entry script");
      }
      const bad = schemaProblem(parsed.data.args_schema);
      if (bad !== null) {
        throw new Error(bad);
      }
      return { fields: parsed.data, entryText: source };
    };
    const inputOf = (input: Input, call: IToolCall | undefined): IToolInput => buildInput(input, conversationOf(call) ?? "model");

    /** The skills plugin's service (optional: each plugin works alone). Typed by the contract in `@agent-harness/agent`, never imported from the plugin. */
    const skillWriter = (): ISkillWriterService | undefined => ctx.get("skill-writer" as never) as ISkillWriterService | undefined;
    /** The `skill` object of `tool_write create`, checked before anything is written; null when the model gave none. */
    const skillOf = (input: Input): { name: string; description: string; body: string; whenToUse?: string } | null => {
      const given = input["skill"];
      if (given === undefined || given === null) {
        return null;
      }
      if (typeof given !== "object" || Array.isArray(given)) {
        throw new Error("`skill` is an object: name, description, body and optionally when_to_use");
      }
      const field = (key: string): string => (typeof (given as Input)[key] === "string" ? ((given as Input)[key] as string).trim() : "");
      const name = field("name");
      if (!SKILL_NAME_RULE.test(name)) {
        throw new Error(`"${name}" is not a skill name: lowercase words joined by single hyphens`);
      }
      if (field("description") === "" || field("body") === "") {
        throw new Error("a skill needs a description and a body");
      }
      return { name, description: field("description"), body: field("body"), ...(field("when_to_use") === "" ? {} : { whenToUse: field("when_to_use") }) };
    };

    const writeOps: Readonly<Record<string, (input: Input, call?: IToolCall) => Promise<string>>> = {
      create: async (input, call) => {
        const scope = scopeOf(input);
        const roots = rootsOf(conversationOf(call));
        const given = skillOf(input);
        const base = inputOf(input, call);
        const refusal = nameRefusal(base.fields.name);
        if (refusal !== null) {
          throw new Error(refusal);
        }
        // the pair: validate and look up everything before the first write
        const writer = skillWriter();
        if ((given !== null || base.fields.skill !== undefined) && writer === undefined) {
          throw new Error("the skills plugin is not mounted: a tool cannot be linked to a skill");
        }
        if (given !== null && base.fields.skill !== undefined && base.fields.skill !== given.name) {
          throw new Error("`manifest.skill` and `skill.name` name different skills: give one");
        }
        if (given !== null && writer!.has(given.name, scope, roots.projectRoot)) {
          throw new Error(`a skill named "${given.name}" already exists in the ${scope} scope`);
        }
        if (given === null && base.fields.skill !== undefined && !writer!.has(base.fields.skill, scope, roots.projectRoot)) {
          throw new Error(`\`manifest.skill\` names "${base.fields.skill}", but no such skill exists in the ${scope} scope: write it with \`skill\``);
        }
        const tool: IToolInput = given === null ? base : { ...base, fields: { ...base.fields, skill: given.name } };
        const read = createTool(scope, roots, tool, { reservedNames: reserved() });
        trust.recordCreated(scope, read.manifest.name, read.manifest.sha256);
        if (given !== null) {
          try {
            await writer!.create({ scope, projectRoot: roots.projectRoot, name: given.name, description: given.description, ...(given.whenToUse === undefined ? {} : { whenToUse: given.whenToUse }), body: given.body, tools: [read.manifest.name], author: conversationOf(call) });
          } catch (error) {
            deleteTool(scope, roots, read.manifest.name);
            trust.revoke(scope, roots.projectRoot, read.manifest.name);
            throw new Error(`the skill was refused, so the tool was removed again: ${reasonOf(error)}`);
          }
        }
        changed("create", read.manifest.name, scope);
        return json({ ok: true, name: read.manifest.name, scope, version: read.manifest.version, ...(given === null ? {} : { skill: { name: given.name, scope } }), next_step: `usable now with ${SCRIPT_TOOL_NAMES.run}; offered as ${SCRIPT_TOOL_PREFIX}${read.manifest.name} from the next turn` });
      },
      update: async (input, call) => {
        const scope = scopeOf(input);
        const roots = rootsOf(conversationOf(call));
        const base = inputOf(input, call);
        const refusal = nameRefusal(base.fields.name);
        if (refusal !== null) {
          throw new Error(refusal);
        }
        // the link survives an update that leaves `skill` out
        const previous = listTools(roots).tools.find((each) => each.name === base.fields.name && each.scope === scope)?.tool?.manifest.skill;
        const tool: IToolInput = base.fields.skill === undefined && previous !== undefined ? { ...base, fields: { ...base.fields, skill: previous } } : base;
        const read = updateTool(scope, roots, tool);
        trust.recordCreated(scope, read.manifest.name, read.manifest.sha256);
        changed("update", read.manifest.name, scope);
        return json({ ok: true, name: read.manifest.name, scope, version: read.manifest.version });
      },
      disable: async (input, call) => {
        const { entry } = find({ ...input, scope: scopeOf(input) }, call);
        setDisabled(entry.folder, true);
        changed("disable", entry.name, entry.scope);
        return json({ ok: true, name: entry.name, scope: entry.scope, state: "disabled" });
      },
      enable: async (input, call) => {
        const { entry } = find({ ...input, scope: scopeOf(input) }, call);
        setDisabled(entry.folder, false);
        changed("enable", entry.name, entry.scope);
        return json({ ok: true, name: entry.name, scope: entry.scope, state: "active" });
      },
      delete: async (input, call) => {
        const scope = scopeOf(input);
        const roots = rootsOf(conversationOf(call));
        const name = str(input, "name");
        const linked = listTools(roots).tools.find((each) => each.name === name && each.scope === scope)?.tool?.manifest.skill;
        deleteTool(scope, roots, name);
        trust.revoke(scope, roots.projectRoot, name);
        const warnings: string[] = [];
        if (linked !== undefined) {
          const writer = skillWriter();
          try {
            const result = writer === undefined ? null : await writer.unlinkTool({ name, skill: linked, scope, projectRoot: roots.projectRoot });
            if (result === null) {
              warnings.push(`the skill "${linked}" may still list "${name}": the skills plugin is not mounted`);
            } else if (result.removed) {
              warnings.push(`the skill "${linked}" listed "${name}"; its list changed, the skill stays`);
            }
          } catch (error) {
            warnings.push(`the skill "${linked}" may still list "${name}": ${reasonOf(error)}`);
          }
        }
        changed("delete", name, scope);
        return json({ ok: true, name, scope, state: "gone", ...(warnings.length === 0 ? {} : { warnings }) });
      },
    };

    const dispatch = (tool: string, ops: Readonly<Record<string, (input: Input, call?: IToolCall) => Promise<string>>>) => async (input: Input, call: IToolCall): Promise<string> => {
      const op = str(input, "op");
      const run = Object.hasOwn(ops, op) ? ops[op] : undefined;
      if (run === undefined) {
        throw new Error(`${tool} needs \`op\`: ${Object.keys(ops).join(", ")}${op === "" ? "" : `, not "${op}"`}`);
      }
      return run(input, call);
    };

    const runOp = async (input: Input, call: IToolCall): Promise<string> => {
      const { entry, roots } = find({ name: input["name"] }, call);
      const args = typeof input["args"] === "object" && input["args"] !== null && !Array.isArray(input["args"]) ? (input["args"] as Record<string, unknown>) : {};
      const result = await executeTool(deps, entry, args, { projectRoot: roots.projectRoot, cwd: sessionFolder(conversationOf(call)), signal: call.signal });
      if (!result.ok) {
        throw new Error(result.text);
      }
      return result.text;
    };

    const manifestSchema = {
      type: "object",
      description: "ops create, update. The manifest without name, hash, version and dates.",
      properties: {
        description: { type: "string", description: "What the tool does and when to use it: the model reads it as the tool description." },
        interpreter: { type: "string", enum: Object.values(TOOL_INTERPRETERS) },
        entry: { type: "string", description: "The entry file name in the tool folder (default run.sh, run.py or run.ts)." },
        args_schema: { type: "object", description: "JSON Schema (type object) of the arguments; the script reads them as one JSON object on stdin and prints {\"ok\":true,\"text\":\"...\"} on stdout." },
        timeout_seconds: { type: "integer" },
        env: { type: "array", items: { type: "string" }, description: "Names of environment variables the script may see." },
        permissions: { type: "object", properties: { access: { type: "string", enum: Object.values(TOOL_ACCESS) }, network: { type: "boolean" } }, required: ["access", "network"] },
        skill: { type: "string", description: "Link to an existing skill of the same scope (it must exist). To write the skill too, use `skill` beside `manifest`." },
      },
      required: ["description", "interpreter", "args_schema", "permissions"],
    };

    ctx.tools.register(
      SCRIPT_TOOL_NAMES.read,
      {
        description:
          "Read the script tools: scripts the user or the project keeps as tools. `op`: `list` (every tool with scope, state, access and trust), `get` (the manifest and the source of the tool `name`).",
        access: "read",
        inputSchema: {
          type: "object",
          properties: {
            op: { type: "string", enum: [...READ_OPS] },
            name: { type: "string", description: "op get. The tool name." },
            scope: { type: "string", enum: SCOPES, description: "op get. Optional: `user` or `project`." },
          },
          required: ["op"],
        },
        handler: dispatch(SCRIPT_TOOL_NAMES.read, { list: listOp, get: getOp }),
      },
      ctx,
    );
    ctx.tools.register(
      SCRIPT_TOOL_NAMES.write,
      {
        description:
          "Write script tools. A person approves every call. `op`: `create` (a new tool from `name`, `manifest` and the entry text `source`; `scope` is `user` (default) or `project`; a name of a built-in or MCP tool is refused), " +
          "`update` (replace a tool; the version goes up and a project tool needs a new approval to run), `disable` and `enable` (hide or offer a tool, its files stay), `delete` (remove its folder). " +
          "`create` may carry `skill` to write a skill that lists the tool, all or nothing. A written tool is usable at once with tool_run and is offered as its own tool from the next turn.",
        access: "write",
        inputSchema: {
          type: "object",
          properties: {
            op: { type: "string", enum: [...WRITE_OPS] },
            name: { type: "string", description: "Lowercase words joined by hyphens." },
            scope: { type: "string", enum: SCOPES },
            manifest: manifestSchema,
            source: { type: "string", description: "ops create, update. The full text of the entry script." },
            skill: {
              type: "object",
              description: "op create. Also write a skill that lists this tool.",
              properties: { name: { type: "string" }, description: { type: "string" }, body: { type: "string" }, when_to_use: { type: "string" } },
              required: ["name", "description", "body"],
            },
          },
          required: ["op", "name"],
        },
        handler: dispatch(SCRIPT_TOOL_NAMES.write, writeOps),
      },
      ctx,
    );
    ctx.tools.register(
      SCRIPT_TOOL_NAMES.run,
      {
        description:
          "Run the script tool `name` with `args` (an object that fits the tool's args_schema). A person is asked before every run. A disabled tool, a tool whose files changed on disk and arguments that do not fit are refused with the reason.",
        access: "read",
        approval: "call",
        inputSchema: {
          type: "object",
          properties: { name: { type: "string" }, args: { type: "object" } },
          required: ["name"],
        },
        handler: runOp,
      },
      ctx,
    );

    const undo = (scope: ToolScope, roots: IToolRoots, names: readonly string[]): string | null => {
      let first: string | null = null;
      for (const name of names) {
        try {
          deleteTool(scope, roots, name);
          trust.revoke(scope, roots.projectRoot, name);
        } catch (error) {
          first ??= reasonOf(error);
        }
      }
      return first;
    };

    const service = new ScriptToolsService(ctx, {
      list: async (projectRoot) =>
        listTools({ userDir, projectRoot }).tools.flatMap((entry): ScriptToolListing[] =>
          entry.tool === null
            ? []
            : [{ name: entry.name, description: entry.tool.manifest.description, access: entry.tool.manifest.permissions.access, scope: entry.scope, skill: entry.tool.manifest.skill ?? null, state: lifecycleOf(entry).kind }],
        ),
      createTools: async (scopeName, projectRoot, tools, author, skill) => {
        const scope = scopeOf({ scope: scopeName });
        const roots: IToolRoots = { userDir, projectRoot };
        const made: string[] = [];
        try {
          for (const each of tools) {
            const tool = buildInput({ name: each.manifest["name"], manifest: skill === null ? each.manifest : { ...each.manifest, skill }, source: each.source }, author ?? "model");
            const refusal = nameRefusal(tool.fields.name);
            if (refusal !== null) {
              throw new Error(refusal);
            }
            const read = createTool(scope, roots, tool, { reservedNames: reserved() });
            made.push(read.manifest.name);
            trust.recordCreated(scope, read.manifest.name, read.manifest.sha256);
          }
        } catch (error) {
          undo(scope, roots, made);
          throw error;
        }
        for (const name of made) {
          changed("create", name, scope);
        }
        return made;
      },
      deleteTools: async (scopeName, projectRoot, names) => {
        const scope = scopeOf({ scope: scopeName });
        const roots: IToolRoots = { userDir, projectRoot };
        const failed = undo(scope, roots, names);
        for (const name of names) {
          changed("delete", name, scope);
        }
        if (failed !== null) {
          throw new Error(failed);
        }
      },
      unlinkSkill: async (skill, scopeName, projectRoot) => {
        const scope = scopeOf({ scope: scopeName });
        const roots: IToolRoots = { userDir, projectRoot };
        const names = listTools(roots).tools.filter((each) => each.scope === scope && each.tool?.manifest.skill === skill).map((each) => each.name);
        for (const name of names) {
          const read = relinkTool(scope, roots, name, null);
          trust.recordCreated(scope, name, read.manifest.sha256);
          changed("update", name, scope);
        }
        return names;
      },
      turnTools: (sessionId) => {
        const conversationId = sessionId.replaceAll("-", "");
        const roots = rootsOf(conversationId);
        return buildScriptTurnTools(listTools(roots), deps, { projectRoot: roots.projectRoot, cwd: sessionFolder(conversationId) });
      },
      trustOf,
      rootOf,
    });
    void service;

    // The gate: a person decides every create or update of a script tool and every run of one that is new or changed. A failed read of the trust asks (never throws).
    let gateRegistered = false;
    registerHook(ctx, {
      id: SCRIPT_TOOL_GATE_HOOK_ID,
      event: HookEvent.PreToolUse,
      kind: HookKind.Gate,
      matcher: [...SCRIPT_TOOL_GATE_MATCHER],
      handler: async (payload) => {
        try {
          const p = payload as { tool_name?: string; tool_input?: unknown; session_id?: string | null };
          const toolName = p.tool_name ?? "";
          const given = typeof p.tool_input === "object" && p.tool_input !== null ? (p.tool_input as Record<string, unknown>) : {};
          const name = toolName === SCRIPT_TOOL_NAMES.run ? given["name"] : toolName.startsWith(SCRIPT_TOOL_PREFIX) ? toolName.slice(SCRIPT_TOOL_PREFIX.length) : undefined;
          const sessionId = p.session_id === null || p.session_id === undefined ? null : p.session_id;
          const found = typeof name === "string" ? trustOf(name, sessionId === null ? null : rootOf(sessionId.replaceAll("-", ""))) : undefined;
          return scriptToolDecision({ toolName, toolInput: p.tool_input, ...(found === undefined ? {} : { trust: found }) }) ?? undefined;
        } catch (error) {
          return { decision: HookDecisionKind.Ask, reason: `the script tool gate could not read the trust of the tool (${error instanceof Error ? error.message : String(error)}): a person decides` };
        }
      },
    });
    gateRegistered = true;

    // The next-turn tools: `script___<name>` through `turn_tools`, only while the gate above is registered (no gate, no script tools).
    registerTurnTools(ctx, { id: "script_tools", factory: scriptTurnToolsFactory({ deps, rootsOf, sessionFolder, gateRegistered: () => gateRegistered }) });
  },
});
