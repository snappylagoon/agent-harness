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
  return entry.access === "read" ? AiToolAccess.Read : AiToolAccess.Write;
}

function textOf(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  return value === undefined ? "" : JSON.stringify(value);
}

class BadToolSchema extends Error {}

export class RegistryToolRuntime implements IAiToolRuntime {
  readonly name = "registry";

  private readonly validators = new Map<string, { readonly schema: unknown; readonly validate: ValidateFunction }>();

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
    private readonly only: readonly string[] | null = null,
    private readonly access: AiToolAccess | null = null,
  ) {}

  private ids(): string[] {
    return this.ctx.tools.ids().filter((id) =>
      (this.only === null || this.only.includes(id)) && (this.access === null || accessOf(this.ctx.tools.require(id)) === this.access));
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
          ...(entry.timeoutSeconds === undefined ? {} : { timeoutSeconds: entry.timeoutSeconds }),
          source: this.name,
        }),
      );
    }
    return specs;
  }

  private checked(id: string, entry: IToolEntry, input: Record<string, unknown>): string | null {
    const schema = entry.inputSchema ?? EMPTY_SCHEMA;
    const checker = this.checkerFor(schema as Record<string, unknown>);
    let known = this.validators.get(id);
    if (known === undefined || known.schema !== schema) {
      try {
        known = { schema, validate: checker.compile(schema as object) };
      } catch (error) {
        throw new BadToolSchema(error instanceof Error ? error.message : String(error));
      }
      this.validators.set(id, known);
    }
    if (known.validate(input)) {
      return null;
    }
    return checker.errorsText(known.validate.errors, { dataVar: "input" });
  }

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
        return aiToolFailedWith(AiToolErrorKind.Target, "bad_schema", `the schema of '${call.tool}' cannot be used: ${error.message}`);
      }
      throw error;
    }
    if (wrong !== null) {
      return aiToolFailedWith(AiToolErrorKind.Input, "invalid_input", wrong);
    }
    const extras: Record<string, unknown> = { callId: call.callId };
    const assignments = ("assignments" in call ? call.assignments : undefined) ?? call.delegates;
    if (assignments !== undefined && assignments !== null) {
      extras.assignments = assignments;
      extras.delegates = assignments;
    }
    for (const key of ["jobs", "caller", "conversationId"] as const) {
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
