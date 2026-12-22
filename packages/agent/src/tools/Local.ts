import { z } from "zod";

import { TimedOut, withTimeout } from "@agent-harness/core/Async";
import type { AiCaller, AiFile } from "@agent-harness/core";
import {
  AiToolAccess,
  AiToolApproval,
  AiToolErrorKind,
  AiToolSpecSchema,
  aiToolCompleted,
  aiToolError,
  aiToolFailed,
  aiToolFailedWith,
  approvalFor,
  type AiToolError,
  type AiToolFailed,
  type AiToolInvocation,
  type AiToolList,
  type AiToolOutcome,
  type AiToolSpec,
  type IAiToolRuntime,
} from "./Contract";
import { jobHandleText } from "./Jobs";


export class AiToolFailure extends Error {
  readonly error: AiToolError;

  constructor(kind: AiToolErrorKind, code: string, message: string, options: { retryable?: boolean } = {}) {
    super(message);
    this.name = "AiToolFailure";
    this.error = aiToolError(kind, code, message, options.retryable ?? false);
  }
}

export type AiToolContext = {
  readonly signal: AbortSignal;
  readonly conversationId: string | null;
  readonly caller: AiCaller | null;
};

export type AiToolFunction = (input: Record<string, unknown>, context: AiToolContext) => unknown;

export type AiToolDeclaration = {
  readonly kind: "ai_tool_declaration";
  readonly name: string;
  readonly description: string | undefined;
  readonly input: z.ZodObject;
  readonly access: AiToolAccess;
  readonly approval: AiToolApproval;
  readonly timeoutSeconds: number;
  readonly run: AiToolFunction;
  readonly background: boolean;
  readonly jobTimeoutSeconds: number | undefined;
  readonly tolerated: Readonly<Record<string, string>>;
};

export type AiToolOptions<S extends z.ZodObject> = {
  name: string;
  description?: string;
  input?: S;
  access?: AiToolAccess;
  approval?: AiToolApproval | null;
  timeoutSeconds?: number;
  background?: boolean;
  jobTimeoutSeconds?: number;
  /** Foreign argument names (name -> reason) that are dropped, with a notice, instead of refused. */
  tolerated?: Readonly<Record<string, string>>;
  run: (input: z.output<S>, context: AiToolContext) => unknown;
};

export function tool<S extends z.ZodObject>(options: AiToolOptions<S>): AiToolDeclaration {
  const access = options.access ?? AiToolAccess.Write;
  return Object.freeze({
    kind: "ai_tool_declaration",
    name: options.name,
    description: options.description,
    input: (options.input ?? z.object({})) as z.ZodObject,
    access,
    approval: approvalFor(access, options.approval),
    timeoutSeconds: options.timeoutSeconds ?? 30,
    run: options.run as AiToolFunction,
    background: options.background === true,
    jobTimeoutSeconds: options.jobTimeoutSeconds,
    tolerated: Object.freeze({ ...(options.tolerated ?? {}) }),
  });
}

export function declared(value: unknown): value is AiToolDeclaration {
  return typeof value === "object" && value !== null && (value as { kind?: unknown }).kind === "ai_tool_declaration";
}

type Registered = {
  readonly spec: AiToolSpec;
  readonly declaration: AiToolDeclaration;
  readonly arguments: z.ZodObject;
};

function failed(kind: AiToolErrorKind, code: string, message: string, retryable: boolean = false): AiToolFailed {
  return aiToolFailedWith(kind, code, message, retryable);
}

export function validationMessage(error: z.ZodError): string {
  return error.issues.map((issue) => `${issue.path.map(String).join(".") || "input"}: ${issue.message}`).join("; ");
}

export function inputSchemaOf(schema: z.ZodType): Record<string, unknown> {
  const json = z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }) as Record<string, unknown>;
  const { $schema: _draft, title: _title, ...rest } = json;
  return rest;
}

/**
 * Splits a call's input into the part that is parsed and the tolerated foreign names that are dropped.
 * Only a name that is in `tolerated` and is not declared in the schema `shape` is dropped.
 * The notice is `ignored input: <names in call order> (<reasons, de-duplicated, joined with "; ">)`, or null.
 */
export function dropTolerated(
  input: unknown,
  tolerated: Readonly<Record<string, string>>,
  shape: Readonly<Record<string, unknown>> = {},
): { kept: unknown; notice: string | null } {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return { kept: input, notice: null };
  }
  const kept: Record<string, unknown> = {};
  const names: string[] = [];
  for (const [key, value] of Object.entries(input)) {
    if (Object.hasOwn(tolerated, key) && !Object.hasOwn(shape, key)) {
      names.push(key);
    } else {
      kept[key] = value;
    }
  }
  if (names.length === 0) {
    return { kept: input, notice: null };
  }
  const reasons = [...new Set(names.map((name) => tolerated[name] as string))];
  return { kept, notice: `ignored input: ${names.join(", ")} (${reasons.join("; ")})` };
}

export class AiToolFiles {
  constructor(
    readonly text: string,
    readonly files: readonly AiFile[],
  ) {}
}

function output(result: unknown): string {
  if (typeof result === "string") {
    return result;
  }
  if (result instanceof AiToolFiles) {
    return result.text;
  }
  const text = JSON.stringify(result, (_key, value: unknown) => (typeof value === "bigint" ? String(value) : value), 2);
  return text === undefined ? "null" : text;
}

export class LocalRuntime implements IAiToolRuntime {
  private readonly registered = new Map<string, Registered>();

  static of(...declarations: readonly unknown[]): LocalRuntime {
    const runtime = new LocalRuntime();
    for (const item of declarations) {
      if (!declared(item)) {
        throw new Error(`${String((item as { name?: unknown } | null)?.name ?? item)} is not a tool: declare it with tool(...)`);
      }
      runtime.register(item);
    }
    return runtime;
  }

  tool<S extends z.ZodObject>(options: AiToolOptions<S>): AiToolDeclaration {
    const declaration = tool(options);
    this.register(declaration);
    return declaration;
  }

  register(declaration: AiToolDeclaration): AiToolSpec {
    if (this.registered.has(declaration.name)) {
      throw new Error(`a tool named '${declaration.name}' is already registered`);
    }
    const schema = declaration.input.strict();
    const spec = AiToolSpecSchema.parse({
      tool: {
        name: declaration.name,
        description: declaration.description || declaration.name,
        inputSchema: inputSchemaOf(schema),
      },
      access: declaration.access,
      approval: approvalFor(declaration.access, declaration.approval),
      timeoutSeconds: declaration.timeoutSeconds,
    });
    this.registered.set(declaration.name, { spec, declaration, arguments: schema });
    return spec;
  }

  async tools(enabled: AiToolList): Promise<AiToolSpec[]> {
    return [...this.registered.entries()]
      .filter(([name]) => enabled.every || enabled.names.has(name))
      .map(([, registered]) => registered.spec);
  }

  async invoke(call: AiToolInvocation): Promise<AiToolOutcome> {
    const registered = this.registered.get(call.tool);
    if (!call.enabled.names.has(call.tool)) {
      return failed(AiToolErrorKind.Denied, "not_enabled", `'${call.tool}' is not enabled for this run`);
    }
    if (registered === undefined) {
      return failed(AiToolErrorKind.Denied, "unknown_tool", `no tool named '${call.tool}' runs here`);
    }
    const { kept, notice } = dropTolerated(call.input, registered.declaration.tolerated, registered.declaration.input.shape);
    const parsed = registered.arguments.safeParse(kept);
    if (!parsed.success) {
      return failed(AiToolErrorKind.Input, "invalid_input", validationMessage(parsed.error), true);
    }
    const spec = registered.spec;
    const jobs = call.jobs;
    const conversationId = call.conversationId ?? null;
    const caller = call.caller;
    if (registered.declaration.background && jobs !== undefined) {
      const declaration = registered.declaration;
      const input = parsed.data as Record<string, unknown>;
      try {
        const job = await jobs.start({
          tool: call.tool,
          callId: call.callId,
          caller: call.caller,
          timeoutSeconds: declaration.jobTimeoutSeconds,
          run: async (signal) => output(await declaration.run(input, { signal, conversationId, caller })),
        });
        return aiToolCompleted(jobHandleText(job));
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return failed(AiToolErrorKind.Target, "job_not_started", message);
      }
    }
    try {
      const result = await withTimeout(spec.timeoutSeconds, async (signal) =>
        registered.declaration.run(parsed.data as Record<string, unknown>, { signal, conversationId, caller }),
      );
      const text = output(result);
      return aiToolCompleted(notice === null ? text : `${notice}\n${text}`, null, result instanceof AiToolFiles ? result.files : []);
    } catch (error) {
      if (error instanceof AiToolFailure) {
        return aiToolFailed(error.error);
      }
      if (error instanceof TimedOut) {
        const again = spec.access === AiToolAccess.Read;
        return failed(AiToolErrorKind.Timeout, "timeout", `no answer in ${spec.timeoutSeconds} s`, again);
      }
      const name = error instanceof Error ? error.name : "Error";
      const message = error instanceof Error ? error.message : String(error);
      return failed(AiToolErrorKind.Target, name, message || name);
    }
  }
}
