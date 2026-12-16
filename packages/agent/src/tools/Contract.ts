import { z } from "zod";

import { JsonValueSchema, repr } from "@agent-harness/core/Base";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import { AiFileSchema } from "@agent-harness/core";
import type { AiFile } from "@agent-harness/core";
import { AiToolSchema } from "@agent-harness/core/ToolDefinition";
import type { IAiDelegateRunner } from "../Delegates";
import type { IAiJobHost } from "./Jobs";
import { AiPermissionSettingsSchema } from "./Permissions";

/**
 * The tool port: what the loop holds, and what every runtime implements.
 *
 * One interface, so the loop holds one thing and never learns where a tool runs:
 *
 *     interface IAiToolRuntime {
 *       tools(enabled: AiToolList): Promise<AiToolSpec[]>;
 *       invoke(call: AiToolInvocation): Promise<AiToolOutcome>;
 *     }
 *
 * `AiToolSpec` is the `AiTool` the model sees plus what the loop needs to run it safely: its access, whether a person
 * must approve it, and how long it may take. `AiToolOutcome` is exactly one of `AiToolCompleted`, `AiToolFailed` or
 * `AiToolDeferred`. Defined here rather than in `agent/` because a runtime returns them and may not import the loop.
 *
 * Lifetime: a runtime that holds a resource (a connection, a sandbox) may declare `open()` (called when a run starts)
 * and `aclose()` (called when it ends). That is Python's `async with runtime:`. Nothing else is promised of it.
 */

/** Why a call failed, which decides what the loop does next: `input` is ours to repair, `target`, `transport` and `timeout` are retried only when `retryable`, `denied` never is. */
export const AiToolErrorKind = {
  /** The input does not fit the tool: the schema check, or the tool's own 400. */
  Input: "input",
  /** It ran and failed, or its dependency did. */
  Target: "target",
  /** It could not be reached. */
  Transport: "transport",
  /** It did not answer in time; it may have acted. */
  Timeout: "timeout",
  /** Not enabled, or approval refused. */
  Denied: "denied",
} as const;
export type AiToolErrorKind = (typeof AiToolErrorKind)[keyof typeof AiToolErrorKind];
export const AiToolErrorKindSchema = z.enum([
  AiToolErrorKind.Input,
  AiToolErrorKind.Target,
  AiToolErrorKind.Transport,
  AiToolErrorKind.Timeout,
  AiToolErrorKind.Denied,
]);

/**
 * `AiCallError`'s shape for a tool call. `retryable` is stated by the runtime: true only when the request never left,
 * or the tool is read-only or idempotent.
 */
export const AiToolErrorSchema = z
  .strictObject({
    kind: AiToolErrorKindSchema,
    code: z.string().min(1),
    message: z.string(),
    retryable: z.boolean(),
  })
  .readonly();
export type AiToolError = z.infer<typeof AiToolErrorSchema>;

/**
 * Whether asking for the call again, corrected, can fix it: only an input that does not fit is ours to repair. A tool
 * that is down, a timeout or a refusal is not.
 */
export function aiToolErrorRepairable(error: AiToolError): boolean {
  return error.kind === AiToolErrorKind.Input;
}

/**
 * How the failure reads to the model, which gets it as the call's error result: the kind, the code, and what happened,
 * so it can tell a bad input from a refusal from a tool that is down.
 */
export function aiToolErrorForModel(error: AiToolError): string {
  return `${error.kind} error (${error.code}): ${error.message}`;
}

/** The error, built from its parts (the three arguments every runtime gives, and `retryable`, never assumed). */
export function aiToolError(
  kind: AiToolErrorKind,
  code: string,
  message: string,
  retryable: boolean = false,
): AiToolError {
  return AiToolErrorSchema.parse({ kind, code, message, retryable });
}

/** What a call can do to the world. Everything but `read` can change something, so everything but `read` needs a person. */
export const AiToolAccess = {
  /** It changes nothing. */
  Read: "read",
  /** It creates or changes something. */
  Write: "write",
  /** It can remove or overwrite: MCP's `destructiveHint`. */
  Delete: "delete",
  /** Nobody said (a server sent no hints): treated as `delete`, but not claimed to be one. */
  Unknown: "unknown",
} as const;
export type AiToolAccess = (typeof AiToolAccess)[keyof typeof AiToolAccess];
export const AiToolAccessSchema = z.enum([
  AiToolAccess.Read,
  AiToolAccess.Write,
  AiToolAccess.Delete,
  AiToolAccess.Unknown,
]);

/** Whether a person is asked before a call. How long their yes then holds is the answer's (`AiApprovalDuration`). */
export const AiToolApproval = {
  None: "none",
  /** Asked before each call, for its exact input, unless the run allows it (`autoApprove`, an earlier approval). */
  Call: "call",
} as const;
export type AiToolApproval = (typeof AiToolApproval)[keyof typeof AiToolApproval];
export const AiToolApprovalSchema = z.enum([AiToolApproval.None, AiToolApproval.Call]);

const ACCESS_ORDER: readonly AiToolAccess[] = [
  AiToolAccess.Read,
  AiToolAccess.Write,
  AiToolAccess.Delete,
  AiToolAccess.Unknown,
];

/** The approval an access implies: none for a read, a person for each call otherwise. */
export function aiToolAccessDefaultApproval(access: AiToolAccess): AiToolApproval {
  return access === AiToolAccess.Read ? AiToolApproval.None : AiToolApproval.Call;
}

/** `read < write < delete < unknown`: how much a call may do, for comparing it with a level. */
export function aiToolAccessRank(access: AiToolAccess): number {
  return ACCESS_ORDER.indexOf(access);
}

/**
 * The approval a tool has: what its access implies, or a stricter one given. Never a laxer one: a tool that can write
 * does not run without a person.
 */
export function approvalFor(access: AiToolAccess, approval?: AiToolApproval | null): AiToolApproval {
  const implied = aiToolAccessDefaultApproval(access);
  if (approval === undefined || approval === null) {
    return implied;
  }
  if (implied === AiToolApproval.Call && approval === AiToolApproval.None) {
    throw new Error(`a tool with access ${repr(access)} can change something, so approval cannot be 'none'`);
  }
  return approval;
}

/** A tool as the loop holds it: the `AiTool` the model is shown, and how it may be run. */
export const AiToolSpecSchema = z
  .preprocess(
    // the approval follows the access: left out, it is what the access implies, and a laxer one is refused
    (data, ctx) => {
      if (typeof data === "object" && data !== null && "access" in data) {
        const record = data as Record<string, unknown>;
        const access = AiToolAccessSchema.safeParse(record.access);
        const given = record.approval === undefined || record.approval === null ? null : AiToolApprovalSchema.safeParse(record.approval);
        if (access.success && (given === null || given.success)) {
          try {
            return { ...record, approval: approvalFor(access.data, given === null ? null : given.data) };
          } catch (error) {
            ctx.addIssue({ code: "custom", message: error instanceof Error ? error.message : String(error) });
            return z.NEVER;
          }
        }
      }
      return data;
    },
    z.strictObject({
      tool: AiToolSchema,
      access: AiToolAccessSchema,
      /** Left out, it is what the access implies. */
      approval: AiToolApprovalSchema.default(AiToolApproval.None),
      timeoutSeconds: z.number().gt(0).default(30),
      location: z.enum(["local", "client"]).default("local"),
      /** The runtime that serves it: its name, which is also its namespace in a router. */
      source: z.string().nullable().default(null),
      /** The hints the server really sent (`readOnlyHint` ...), or none: what `access` was judged from. */
      annotations: z.record(z.string(), z.boolean()).nullable().default(null),
      /** Why `access` is what it is, when the client said (`unknown`: `catalog_unavailable`). */
      accessReason: z.string().nullable().default(null),
      /** The JSON Schema of the structured result, when the tool declares one (an MCP server's `outputSchema`); null: it returns text. For an app to show, never sent to a model. */
      outputSchema: z.record(z.string(), z.unknown()).nullable().default(null),
    }),
  )
  .readonly();
export type AiToolSpec = z.infer<typeof AiToolSpecSchema>;
export type AiToolSpecInput = z.input<typeof AiToolSpecSchema>;

/** The name the model calls the tool by. */
export function aiToolSpecName(spec: AiToolSpec): string {
  return spec.tool.name;
}

/** Whether a person must approve each call, for its exact input, before it runs. */
export function aiToolSpecNeedsApproval(spec: AiToolSpec): boolean {
  return spec.approval !== AiToolApproval.None;
}

/**
 * `spec` with `update` changed (Python's `model_copy(update=...)`: not re-validated, so a caller that changes the access
 * also sets the approval, through `approvalFor`).
 */
export function aiToolSpecWith(spec: AiToolSpec, update: Partial<AiToolSpec>): AiToolSpec {
  return Object.freeze({ ...spec, ...update });
}

/** A runtime could not list its tools: its server is down or refused. The run is `failed` with this as the reason. */
export class AiToolsUnavailable extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AiToolsUnavailable";
  }
}

/** Narrowing a list to a name it does not list; `names` are those it does not. */
export class AiToolNotListed extends Error {
  readonly names: readonly string[];

  constructor(names: readonly string[]) {
    super(`not enabled: ${repr([...names])}`);
    this.name = "AiToolNotListed";
    this.names = names;
  }
}

/**
 * The tools a run may call, by name. The runtime lists and invokes only these.
 *
 * `aiToolListEverything()` asks a runtime to **list** every tool it serves: what an agent with no explicit list starts
 * from. An invocation always carries the names the run enabled, never `every`, so a runtime invokes only what it was
 * named.
 */
export const AiToolListSchema = z
  .strictObject({
    names: z.set(z.string()).default(() => new Set<string>()),
    every: z.boolean().default(false),
  })
  .readonly();
export type AiToolList = z.infer<typeof AiToolListSchema>;

export function aiToolListOf(names: Iterable<string>): AiToolList {
  return Object.freeze({ names: new Set(names), every: false });
}

export function aiToolListEverything(): AiToolList {
  return Object.freeze({ names: new Set<string>(), every: true });
}

/** Whether a runtime lists `name` for this list. */
export function aiToolListLists(list: AiToolList, name: string): boolean {
  return list.every || list.names.has(name);
}

/** The `names` this list does not list, in order: what a request asks for beyond it. */
export function aiToolListUnlisted(list: AiToolList, names: Iterable<string>): string[] {
  return [...names].filter((name) => !aiToolListLists(list, name));
}

/** This list narrowed to `names`, which it must list: a list is never widened. */
export function aiToolListNarrowed(list: AiToolList, names: Iterable<string>): AiToolList {
  const wanted = [...names];
  const stray = aiToolListUnlisted(list, wanted);
  if (stray.length > 0) {
    throw new AiToolNotListed(stray);
  }
  return aiToolListOf(wanted);
}

export const AiToolInvocationSchema = z
  .strictObject({
    /** The loop's id for the call; idempotency for the runtime. */
    callId: z.string().min(1),
    tool: z.string(),
    input: z.record(z.string(), JsonValueSchema).default(() => ({})),
    /** Checked on every invoke, not only when listing. */
    enabled: AiToolListSchema,
    deadline: z.date().nullable().default(null),
    /** Whom the call is for: a runtime may use it; none forwards it to a server. */
    caller: AiCallerSchema.nullable().default(null),
    /**
     * Fires when the loop gives the call up (the turn was stopped, or the batch closed): a runtime that started other work
     * for the call, a sub-agent, stops it. Never data: it is not stored or sent anywhere.
     */
    signal: z.custom<AbortSignal>((value) => value instanceof AbortSignal).optional(),
    /** Where a `background` tool starts its job (`Jobs.ts`). Never data: a live object of the loop's. */
    jobs: z.custom<IAiJobHost>((value) => typeof value === "object" && value !== null).optional(),
    /** The conversation the call runs in (a session's id without dashes, for a session turn): what a tool that is about it reads. */
    conversationId: z.string().min(1).nullable().optional(),
    /** Runs a delegate in a child session (`agent/Delegates.ts`). Never data, like `jobs`. */
    delegates: z.custom<IAiDelegateRunner>((value) => typeof value === "object" && value !== null).optional(),
    /** Effective run permissions supplied by the host, separate from the model's tool input. */
    permissions: z.lazy(() => AiPermissionSettingsSchema).optional(),
  })
  .readonly();
export type AiToolInvocation = z.infer<typeof AiToolInvocationSchema>;
export type AiToolInvocationInput = z.input<typeof AiToolInvocationSchema>;

/**
 * What a runtime wrapper did to an outcome on its way to the model, for the loop to announce: what a screen took out
 * (`redacted`, counts by kind, `Screen.ts`), or the mock that answered instead of the tool (`Overrides.ts`).
 */
export const AiToolProvenanceSchema = z
  .strictObject({
    redacted: z.record(z.string(), z.number().int()).default(() => ({})),
    /** The mock entry's name. */
    mock: z.string().nullable().default(null),
    /** Which of the tool's mocks, from 0. */
    mockSequence: z.number().int().nullable().default(null),
    /** A sub-agent call: the session the delegate ran in (`agent/Delegates.ts`). */
    childSessionId: z.string().nullable().optional(),
  })
  .readonly();
export type AiToolProvenance = z.infer<typeof AiToolProvenanceSchema>;

export const AiToolCompletedSchema = z
  .strictObject({
    kind: z.literal("completed").default("completed"),
    /** What the model reads. */
    output: z.string(),
    provenance: AiToolProvenanceSchema.nullable().default(null),
    /** Files the model reads too (an image a tool looked at): said in the tool message after the result. */
    // lazy: the schema comes from the core barrel, which a bundle may not have run yet when this module is set up
    files: z.array(z.lazy(() => AiFileSchema)).readonly().default(() => []),
  })
  .readonly();
export type AiToolCompleted = z.infer<typeof AiToolCompletedSchema>;

export const AiToolFailedSchema = z
  .strictObject({
    kind: z.literal("failed").default("failed"),
    error: AiToolErrorSchema,
    provenance: AiToolProvenanceSchema.nullable().default(null),
  })
  .readonly();
export type AiToolFailed = z.infer<typeof AiToolFailedSchema>;

/** The answer will arrive later, through `resolve`. The loop holds no deferral before phase 5. */
export const AiToolDeferredSchema = z
  .strictObject({
    kind: z.literal("deferred").default("deferred"),
    token: z.string(),
    deadline: z.date(),
  })
  .readonly();
export type AiToolDeferred = z.infer<typeof AiToolDeferredSchema>;

export const AiToolOutcomeSchema = z.discriminatedUnion("kind", [
  AiToolCompletedSchema,
  AiToolFailedSchema,
  AiToolDeferredSchema,
]);
export type AiToolOutcome = AiToolCompleted | AiToolFailed | AiToolDeferred;

/** A completed outcome. */
export function aiToolCompleted(output: string, provenance: AiToolProvenance | null = null, files: readonly AiFile[] = []): AiToolCompleted {
  return AiToolCompletedSchema.parse({ output, provenance, files });
}

/** A failed outcome. */
export function aiToolFailed(error: AiToolError, provenance: AiToolProvenance | null = null): AiToolFailed {
  return AiToolFailedSchema.parse({ error, provenance });
}

/** A failed outcome from its parts. */
export function aiToolFailedWith(
  kind: AiToolErrorKind,
  code: string,
  message: string,
  retryable: boolean = false,
): AiToolFailed {
  return aiToolFailed(aiToolError(kind, code, message, retryable));
}

/** What `IAiToolRuntime.unasked` is asked about: the call, and the run's `allow` rules and session (a shell call reads `bash:inside_folder` from them). */
export type AiUnaskedCall = {
  readonly tool: string;
  readonly input: Readonly<Record<string, unknown>>;
  readonly allow?: readonly string[];
  readonly conversationId?: string | null;
};

/**
 * Where tools run. **The runtime never retries**: the loop re-dispatches. It checks the enabled list and the input
 * schema on every invoke, so a call to a tool never offered is `denied` without running, and a bad input is `input`.
 *
 * Optional members, which the wrappers read when they are there:
 * - `open()` / `aclose()`: the runtime's lifetime (Python's `async with`), entered for the run and closed after it.
 * - `offersOwn`: its tools are listed whatever the enabled list holds, even none (`resolveTools`).
 * - `name`: the namespace a router mounts it under when it is given in a list.
 */
export interface IAiToolRuntime {
  readonly name?: string;
  readonly offersOwn?: boolean;
  tools(enabled: AiToolList): Promise<AiToolSpec[]>;
  invoke(call: AiToolInvocation): Promise<AiToolOutcome>;
  /**
   * Whether this runtime says a call that would be asked about needs no asking: its input names something the person gave unasked access
   * to (a file tool, a path inside a folder given with `full` access). A deny rule still wins; nothing else is widened. Left out: never.
   */
  unasked?(call: AiUnaskedCall): boolean;
  open?(): Promise<unknown>;
  aclose?(): Promise<void>;
}

/** Whether `value` is shaped like a runtime (Python's `isinstance(x, AiToolRuntime)`: it has both methods). */
export function isAiToolRuntime(value: unknown): value is IAiToolRuntime {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { tools?: unknown }).tools === "function" &&
    typeof (value as { invoke?: unknown }).invoke === "function"
  );
}
