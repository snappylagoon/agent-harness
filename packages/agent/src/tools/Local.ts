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

/**
 * `LocalRuntime`: tools that are functions in this process.
 *
 * A function becomes a tool by declaring its input as a zod object, so the declaration and the code cannot disagree
 * (Python derived the schema from the signature; TypeScript has no runtime types, so the schema is the declaration):
 *
 *     const runtime = new LocalRuntime();
 *     runtime.tool({
 *       name: "current_time",
 *       description: "The current time in a timezone.",
 *       input: z.object({ timezone: z.string().default("UTC") }),
 *       access: AiToolAccess.Read,
 *       run: async ({ timezone }) => ...,
 *     });
 *
 * - **The enabled list and the input are checked on every invoke**: a call to a tool never enabled is `denied` without
 *   running, and an input that does not fit the schema is `input`, so repair can fix it before anything runs.
 * - **A tool that can change something needs approval to exist.** Its approval follows its access (`read` asks no one,
 *   the rest ask for each call, for its exact input) and may be made stricter, never laxer: `AiToolSpec` refuses it.
 * - **A tool reports a failure it understands by throwing `AiToolFailure`**, with the kind the loop branches on;
 *   anything else it throws is a `target` failure. It never retries: the loop does.
 * - **A `background` tool returns a handle, not its result**: given a job host (`invocation.jobs`) the call starts a job that runs the
 *   function (with the job's signal, and `jobTimeoutSeconds` as its time limit) and completes at once with `jobHandleText`. The
 *   input, access and approval rules are the same, so a background write is approved before it starts. Without a host it runs inline.
 * - A function that takes longer than its timeout is answered `timeout`; JavaScript cannot stop it, so it is handed an
 *   `AbortSignal` to watch. A synchronous function blocks the event loop while it runs (there are no worker threads).
 */

/** Thrown by a tool for a failure it understands, so the loop gets the right kind. */
export class AiToolFailure extends Error {
  readonly error: AiToolError;

  constructor(kind: AiToolErrorKind, code: string, message: string, options: { retryable?: boolean } = {}) {
    super(message);
    this.name = "AiToolFailure";
    this.error = aiToolError(kind, code, message, options.retryable ?? false);
  }
}

/** What a tool function is given beside its input: the call it is part of. */
export type AiToolContext = {
  readonly signal: AbortSignal;
  /** The conversation the call runs in (a session's id without dashes); null outside one. A tool about its session reads it. */
  readonly conversationId: string | null;
  /** Whom the call is for. */
  readonly caller: AiCaller | null;
};

/** A tool function, as a runtime calls it: the validated input, and a signal that fires at its timeout. */
export type AiToolFunction = (input: Record<string, unknown>, context: AiToolContext) => unknown;

/** What `tool(...)` says about a function, kept until a runtime registers it. */
export type AiToolDeclaration = {
  readonly kind: "ai_tool_declaration";
  readonly name: string;
  readonly description: string | undefined;
  readonly input: z.ZodObject;
  readonly access: AiToolAccess;
  readonly approval: AiToolApproval;
  readonly timeoutSeconds: number;
  readonly run: AiToolFunction;
  /** Runs as a background job (`tools/Jobs.ts`) when the call has a job host: the call returns the job's handle. */
  readonly background: boolean;
  /** A background job's time limit in seconds; left out, `DEFAULT_JOB_SECONDS`. */
  readonly jobTimeoutSeconds: number | undefined;
};

export type AiToolOptions<S extends z.ZodObject> = {
  name: string;
  /** What the model is told it does; left out, the name. */
  description?: string;
  /** Left out, the tool takes no input. */
  input?: S;
  /** Default `write`: a person approves each call. */
  access?: AiToolAccess;
  /** Stricter than the access implies, never laxer. */
  approval?: AiToolApproval | null;
  timeoutSeconds?: number;
  /** Return a job handle at once and run in the background (needs a job host on the call; else runs inline). */
  background?: boolean;
  /** The time limit of the background job, in seconds. */
  jobTimeoutSeconds?: number;
  run: (input: z.output<S>, context: AiToolContext) => unknown;
};

/**
 * Declare a function a tool with no runtime in sight: `new AiAgent("triage", { tools: [lookup, writeNote] })` is all it
 * takes.
 *
 *     const lookup = tool({ name: "lookup", input: z.object({ topic: z.string() }), access: AiToolAccess.Read, run })
 *     const writeNote = tool({ name: "write_note", input: z.object({ text: z.string() }), run })   // it can write: a person approves
 *
 * A tool's approval follows its access and may be made stricter (`approval: call` on a read), never laxer.
 */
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
  });
}

/** Whether `value` is a declaration `tool(...)` made (Python's `declared(function) is not None`). */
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

/** The issues of a refused input as one line each, `path: message`, joined by `; `. */
export function validationMessage(error: z.ZodError): string {
  return error.issues.map((issue) => `${issue.path.map(String).join(".") || "input"}: ${issue.message}`).join("; ");
}

/** The JSON schema of an input object: what the model is shown, without the draft marker and the title. */
export function inputSchemaOf(schema: z.ZodType): Record<string, unknown> {
  const json = z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }) as Record<string, unknown>;
  const { $schema: _draft, title: _title, ...rest } = json;
  return rest;
}

/** What a tool function returns when the model is to read files too (an image): the words, and the files said after them. */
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

  /** A runtime of functions declared with `tool(...)`. */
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

  /** Declare and register a tool in one step; the declaration comes back, so it still works as a value. */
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

  /** The enabled tools this runtime serves, in the order they were registered. */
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
    const parsed = registered.arguments.safeParse(call.input);
    if (!parsed.success) {
      return failed(AiToolErrorKind.Input, "invalid_input", validationMessage(parsed.error));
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
      return aiToolCompleted(output(result), null, result instanceof AiToolFiles ? result.files : []);
    } catch (error) {
      if (error instanceof AiToolFailure) {
        return aiToolFailed(error.error);
      }
      if (error instanceof TimedOut) {
        // a read can be asked again; any other may have acted
        const again = spec.access === AiToolAccess.Read;
        return failed(AiToolErrorKind.Timeout, "timeout", `no answer in ${spec.timeoutSeconds} s`, again);
      }
      // the tool's own bug or its dependency's failure: told to the model
      const name = error instanceof Error ? error.name : "Error";
      const message = error instanceof Error ? error.message : String(error);
      return failed(AiToolErrorKind.Target, name, message || name);
    }
  }
}
