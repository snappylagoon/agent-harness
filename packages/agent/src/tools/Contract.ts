import { z } from "zod";

import { JsonValueSchema, repr } from "@agent-harness/core/Base";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import { AiFileSchema } from "@agent-harness/core";
import type { AiFile } from "@agent-harness/core";
import { AiToolSchema } from "@agent-harness/core/ToolDefinition";
import type { IAgentAssignmentRunner, LegacyAssignmentRunner } from "../AgentAssignments";
import type { IAiJobHost } from "./Jobs";
import { AiPermissionSettingsSchema } from "./Permissions";


export const AiToolErrorKind = {
  Input: "input",
  Target: "target",
  Transport: "transport",
  Timeout: "timeout",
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

export const AiToolErrorSchema = z
  .strictObject({
    kind: AiToolErrorKindSchema,
    code: z.string().min(1),
    message: z.string(),
    retryable: z.boolean(),
  })
  .readonly();
export type AiToolError = z.infer<typeof AiToolErrorSchema>;

export function aiToolErrorRepairable(error: AiToolError): boolean {
  return error.kind === AiToolErrorKind.Input && error.retryable;
}

export function aiToolErrorForModel(error: AiToolError): string {
  return `${error.kind} error (${error.code}): ${error.message}`;
}

export function aiToolError(
  kind: AiToolErrorKind,
  code: string,
  message: string,
  retryable: boolean = false,
): AiToolError {
  return AiToolErrorSchema.parse({ kind, code, message, retryable });
}

export const AiToolAccess = {
  Read: "read",
  Write: "write",
  Delete: "delete",
  Unknown: "unknown",
} as const;
export type AiToolAccess = (typeof AiToolAccess)[keyof typeof AiToolAccess];
export const AiToolAccessSchema = z.enum([
  AiToolAccess.Read,
  AiToolAccess.Write,
  AiToolAccess.Delete,
  AiToolAccess.Unknown,
]);

export const AiToolApproval = {
  None: "none",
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

export function aiToolAccessDefaultApproval(access: AiToolAccess): AiToolApproval {
  return access === AiToolAccess.Read ? AiToolApproval.None : AiToolApproval.Call;
}

export function aiToolAccessRank(access: AiToolAccess): number {
  return ACCESS_ORDER.indexOf(access);
}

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

export const AiToolSpecSchema = z
  .preprocess(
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
      approval: AiToolApprovalSchema.default(AiToolApproval.None),
      timeoutSeconds: z.number().gt(0).default(30),
      location: z.enum(["local", "client"]).default("local"),
      source: z.string().nullable().default(null),
      annotations: z.record(z.string(), z.boolean()).nullable().default(null),
      accessReason: z.string().nullable().default(null),
      outputSchema: z.record(z.string(), z.unknown()).nullable().default(null),
    }),
  )
  .readonly();
export type AiToolSpec = z.infer<typeof AiToolSpecSchema>;
export type AiToolSpecInput = z.input<typeof AiToolSpecSchema>;

export function aiToolSpecName(spec: AiToolSpec): string {
  return spec.tool.name;
}

export function aiToolSpecNeedsApproval(spec: AiToolSpec): boolean {
  return spec.approval !== AiToolApproval.None;
}

export function aiToolSpecWith(spec: AiToolSpec, update: Partial<AiToolSpec>): AiToolSpec {
  return Object.freeze({ ...spec, ...update });
}

export class AiToolsUnavailable extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AiToolsUnavailable";
  }
}

export class AiToolNotListed extends Error {
  readonly names: readonly string[];

  constructor(names: readonly string[]) {
    super(`not enabled: ${repr([...names])}`);
    this.name = "AiToolNotListed";
    this.names = names;
  }
}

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

export function aiToolListLists(list: AiToolList, name: string): boolean {
  return list.every || list.names.has(name);
}

export function aiToolListUnlisted(list: AiToolList, names: Iterable<string>): string[] {
  return [...names].filter((name) => !aiToolListLists(list, name));
}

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
    callId: z.string().min(1),
    tool: z.string(),
    input: z.record(z.string(), JsonValueSchema).default(() => ({})),
    enabled: AiToolListSchema,
    deadline: z.date().nullable().default(null),
    caller: AiCallerSchema.nullable().default(null),
    signal: z.custom<AbortSignal>((value) => value instanceof AbortSignal).optional(),
    jobs: z.custom<IAiJobHost>((value) => typeof value === "object" && value !== null).optional(),
    conversationId: z.string().min(1).nullable().optional(),
    assignments: z.custom<IAgentAssignmentRunner>((value) => typeof value === "object" && value !== null).optional(),
    delegates: z.custom<LegacyAssignmentRunner>((value) => typeof value === "object" && value !== null).optional(),
    permissions: z.lazy(() => AiPermissionSettingsSchema).optional(),
  })
  .readonly();
export type AiToolInvocation = z.infer<typeof AiToolInvocationSchema>;
export type AiToolInvocationInput = z.input<typeof AiToolInvocationSchema>;

export const AiToolProvenanceSchema = z
  .strictObject({
    redacted: z.record(z.string(), z.number().int()).default(() => ({})),
    mock: z.string().nullable().default(null),
    mockSequence: z.number().int().nullable().default(null),
    childSessionId: z.string().nullable().optional(),
  })
  .readonly();
export type AiToolProvenance = z.infer<typeof AiToolProvenanceSchema>;

export const AiToolCompletedSchema = z
  .strictObject({
    kind: z.literal("completed").default("completed"),
    output: z.string(),
    provenance: AiToolProvenanceSchema.nullable().default(null),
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

export function aiToolCompleted(output: string, provenance: AiToolProvenance | null = null, files: readonly AiFile[] = []): AiToolCompleted {
  return AiToolCompletedSchema.parse({ output, provenance, files });
}

export function aiToolFailed(error: AiToolError, provenance: AiToolProvenance | null = null): AiToolFailed {
  return AiToolFailedSchema.parse({ error, provenance });
}

export function aiToolFailedWith(
  kind: AiToolErrorKind,
  code: string,
  message: string,
  retryable: boolean = false,
): AiToolFailed {
  return aiToolFailed(aiToolError(kind, code, message, retryable));
}

export type AiUnaskedCall = {
  readonly tool: string;
  readonly input: Readonly<Record<string, unknown>>;
  readonly allow?: readonly string[];
  readonly conversationId?: string | null;
};

export interface IAiToolRuntime {
  readonly name?: string;
  readonly offersOwn?: boolean;
  tools(enabled: AiToolList): Promise<AiToolSpec[]>;
  invoke(call: AiToolInvocation): Promise<AiToolOutcome>;
  unasked?(call: AiUnaskedCall): boolean;
  open?(): Promise<unknown>;
  aclose?(): Promise<void>;
}

export function isAiToolRuntime(value: unknown): value is IAiToolRuntime {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { tools?: unknown }).tools === "function" &&
    typeof (value as { invoke?: unknown }).invoke === "function"
  );
}
