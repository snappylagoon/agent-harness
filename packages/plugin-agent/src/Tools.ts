import type { Context, IToolEntry } from "@agent-harness/kernel";
import Ajv from "ajv";
import type { ValidateFunction } from "ajv";
import Ajv2019 from "ajv/dist/2019";
import Ajv2020 from "ajv/dist/2020";

import { AiToolSchema } from "@agent-harness/core/ToolDefinition";
import {
  AiToolAccess,
  AiToolErrorKind,
  AiToolSpecSchema,
  aiToolCompleted,
  aiToolFailed,
  aiToolFailedWith,
  aiToolListLists,
  approvalFor,
} from "@agent-harness/agent/tools/Contract";
import type { AiToolInvocation, AiToolList, AiToolOutcome, AiToolSpec, AiUnaskedCall, IAiToolRuntime } from "@agent-harness/agent/tools/Contract";
import { ToolCallFailed } from "@agent-harness/plugin-tools/Runtime";

const EMPTY_SCHEMA = { type: "object", properties: {}, additionalProperties: true };

function accessOf(entry: IToolEntry): AiToolAccess {
  // a registry entry that does not say is a write: a person approves it
  return entry.access === "read" ? AiToolAccess.Read : AiToolAccess.Write;
}

function textOf(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  return value === undefined ? "" : JSON.stringify(value);
}

/**
 * The `tools` registry as the loop's tool runtime. It reads the registry at each listing and each call, so what a model may
 * call is whatever is mounted *now*: a tool whose plugin was unmounted is answered as a tool error (`unavailable`), and a tool
 * whose plugin was edited runs its new code on the next call. The agent holds this one object for its whole life.
 */
/** A tool's input schema that cannot be compiled: the tool's, not the call's, fault. */
class BadToolSchema extends Error {}

export class RegistryToolRuntime implements IAiToolRuntime {
  readonly name = "registry";

  private readonly validators = new Map<string, { readonly schema: unknown; readonly validate: ValidateFunction }>();

  // one checker per draft a schema can name: a tool whose schema says `$schema: .../2020-12/schema` (the newer MCP servers' own) is not a draft-07 schema, and draft-07's checker
  // refuses to compile it. A schema that names no draft is checked as it always was, as draft-07.
  private readonly ajv = new Ajv({ strict: false, allErrors: true });
  private readonly ajv2019 = new Ajv2019({ strict: false, allErrors: true });
  private readonly ajv2020 = new Ajv2020({ strict: false, allErrors: true });

  private checkerFor(schema: Record<string, unknown>): Ajv | Ajv2019 | Ajv2020 {
    const declared = typeof schema["$schema"] === "string" ? schema["$schema"] : "";
    if (declared === "" || declared.includes("draft-07")) {
      return this.ajv;
    }
    if (declared.includes("2019-09")) {
      return this.ajv2019;
    }
    if (declared.includes("2020-12")) {
      return this.ajv2020;
    }
    throw new BadToolSchema(`unsupported $schema '${declared}'`);
  }

  constructor(
    private readonly ctx: Context,
    /** Narrow what is offered (a delegate's own tools): ids only; default everything registered. */
    private readonly only: readonly string[] | null = null,
  ) {}

  private ids(): string[] {
    return this.ctx.tools.ids().filter((id) => this.only === null || this.only.includes(id));
  }

  async tools(enabled: AiToolList): Promise<AiToolSpec[]> {
    const specs: AiToolSpec[] = [];
    for (const id of this.ids()) {
      if (!aiToolListLists(enabled, id)) {
        continue;
      }
      const entry = this.ctx.tools.require(id);
      const access = accessOf(entry);
      specs.push(
        AiToolSpecSchema.parse({
          tool: AiToolSchema.parse({
            name: id,
            description: entry.description ?? id,
            inputSchema: entry.inputSchema ?? EMPTY_SCHEMA,
          }),
          access,
          approval: approvalFor(access, entry.approval ?? null),
          source: this.name,
        }),
      );
    }
    return specs;
  }

  /** Why `input` does not fit the tool's schema, or null when it does. Throws `BadToolSchema` for a schema that cannot be used. */
  private checked(id: string, entry: IToolEntry, input: Record<string, unknown>): string | null {
    const schema = entry.inputSchema ?? EMPTY_SCHEMA;
    const checker = this.checkerFor(schema as Record<string, unknown>);
    let known = this.validators.get(id);
    if (known === undefined || known.schema !== schema) {
      try {
        known = { schema, validate: checker.compile(schema as object) };
      } catch (error) {
        // an unresolvable `$ref`, a meta-schema the checker does not hold: the tool's own schema is broken, which is not the model's mistake
        throw new BadToolSchema(error instanceof Error ? error.message : String(error));
      }
      this.validators.set(id, known);
    }
    if (known.validate(input)) {
      return null;
    }
    return checker.errorsText(known.validate.errors, { dataVar: "input" });
  }

  /** A tool that knows a call needs no asking (its input is in a folder given with full access) says so. */
  unasked(call: AiUnaskedCall): boolean {
    return this.ids().includes(call.tool) && this.ctx.tools.get(call.tool)?.unasked?.(call.input, { allow: call.allow ?? [], conversationId: call.conversationId ?? null }) === true;
  }

  async invoke(call: AiToolInvocation): Promise<AiToolOutcome> {
    if (!aiToolListLists(call.enabled, call.tool)) {
      return aiToolFailedWith(AiToolErrorKind.Denied, "not_enabled", `'${call.tool}' is not enabled for this run`);
    }
    const entry = this.ids().includes(call.tool) ? this.ctx.tools.get(call.tool) : undefined;
    if (entry === undefined) {
      return aiToolFailedWith(
        AiToolErrorKind.Target,
        "unavailable",
        `the tool '${call.tool}' is not available: no plugin provides it now (it was unmounted); available: ${this.ids().join(", ") || "none"}`,
      );
    }
    let wrong: string | null;
    try {
      wrong = this.checked(call.tool, entry, call.input);
    } catch (error) {
      if (error instanceof BadToolSchema) {
        // nothing was sent to the tool: its schema cannot be used to check a call
        return aiToolFailedWith(AiToolErrorKind.Target, "bad_schema", `the schema of '${call.tool}' cannot be used: ${error.message}`);
      }
      throw error;
    }
    if (wrong !== null) {
      return aiToolFailedWith(AiToolErrorKind.Input, "invalid_input", wrong);
    }
    // the loop's own id for the call goes on, so a job or a sub-agent session started by the tool names the call it came from
    const extras: Record<string, unknown> = { callId: call.callId };
    for (const key of ["jobs", "delegates", "caller", "conversationId"] as const) {
      if (call[key] !== undefined && call[key] !== null) {
        extras[key] = call[key];
      }
    }
    try {
      const output = await entry.handler(call.input, { signal: call.signal ?? new AbortController().signal, extras });
      return aiToolCompleted(textOf(output));
    } catch (error) {
      if (error instanceof ToolCallFailed) {
        return aiToolFailed(error.error);
      }
      return aiToolFailedWith(AiToolErrorKind.Target, "tool_error", error instanceof Error ? error.message : String(error));
    }
  }
}
