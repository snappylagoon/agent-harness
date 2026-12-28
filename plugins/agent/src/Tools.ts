import type { Context, IToolEntry, AiToolAccess, AiToolInvocation, AiToolList, AiToolOutcome, AiToolSpec, AiUnaskedCall, IAiToolRuntime } from "@agent-harness/plugin-sdk";
import { getAgentBindings } from "./HostBindings";

const EMPTY_SCHEMA = { type: "object", properties: {}, additionalProperties: true };

function accessOf(entry: IToolEntry): AiToolAccess {
  const { AiToolAccess } = getAgentBindings();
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

  private inputValidator: ((schema: object) => (input: unknown) => string | undefined) | undefined;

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
    const { aiToolListLists, AiToolSpecSchema, AiToolSchema, approvalFor } = getAgentBindings();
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

  private checked(entry: IToolEntry, input: Record<string, unknown>): string | null {
    const schema = (entry.inputSchema ?? EMPTY_SCHEMA) as object;
    const validateSchema = this.inputValidator ?? (this.inputValidator = getAgentBindings().createToolInputValidator());
    let validate: (input: unknown) => string | undefined;
    try {
      validate = validateSchema(schema);
    } catch (error) {
      throw new BadToolSchema(error instanceof Error ? error.message : String(error));
    }
    return validate(input) ?? null;
  }

  unasked(call: AiUnaskedCall): boolean {
    return this.ids().includes(call.tool) && this.ctx.tools.get(call.tool)?.unasked?.(call.input, { allow: call.allow ?? [], conversationId: call.conversationId ?? null }) === true;
  }

  async invoke(call: AiToolInvocation): Promise<AiToolOutcome> {
    const { aiToolListLists, aiToolFailedWith, AiToolErrorKind, aiToolCompleted, ToolCallFailed, aiToolFailed } = getAgentBindings();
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
      wrong = this.checked(entry, call.input);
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
