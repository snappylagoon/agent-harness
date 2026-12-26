
import Ajv2020 from "ajv/dist/2020";
import { z } from "zod";
import { HarnessId } from "@agent-harness/core";
import { normalTags, repoTag } from "@agent-harness/core/MemoryTags";
import { INTERNAL_HARNESS_NAME } from "@agent-harness/agent/harness/Internal";

export const CODING_VERSION = 1;
export const MAX_FETCH_REFS = 5;
export const OUTPUT_SCHEMA_MAX_BYTES = 64_000;

function pathParts(path: string): string[] {
  return path.split("/").filter((part) => part !== "" && part !== ".");
}

function outsideWorkspace(path: string): string | null {
  if (path === "" || path.startsWith("/") || path.split("/").includes("..") || path.includes("\\")) {
    return `${JSON.stringify(path)} must be a relative path inside the workspace`;
  }
  return null;
}

export const CodingCloneSourceSchema = z
  .strictObject({
    kind: z.literal("clone").default("clone"),
    url: z.string().min(1),
    credentialRef: z.string().min(1).nullable().default(null),
    fetchRefs: z
      .array(z.string())
      .max(MAX_FETCH_REFS)
      .readonly()
      .default(() => []),
  })
  .readonly();
export type CodingCloneSource = z.infer<typeof CodingCloneSourceSchema>;

export const CodingBundleSourceSchema = z
  .strictObject({
    kind: z.literal("bundle").default("bundle"),
    baseCommit: z.string().min(1),
    branch: z.string().min(1),
    key: z.string().min(1),
  })
  .readonly();

export const CodingSourceSchema = z.discriminatedUnion("kind", [CodingCloneSourceSchema, CodingBundleSourceSchema]);
export type CodingSource = z.infer<typeof CodingSourceSchema>;

export function isCodingCloneSource(source: CodingSource): source is CodingCloneSource {
  return source.kind === "clone";
}

export const CodingRepoSchema = z
  .strictObject({
    name: z.string().min(1),
    ref: z.string().nullable().default(null),
    writable: z.boolean().default(false),
    source: CodingSourceSchema,
  })
  .superRefine((repo, ctx) => {
    const outside = outsideWorkspace(repo.name);
    if (outside !== null) {
      ctx.addIssue({ code: "custom", path: ["name"], message: outside });
    } else if (pathParts(repo.name).length !== 1) {
      ctx.addIssue({
        code: "custom",
        path: ["name"],
        message: `a repository's name is one directory, not ${JSON.stringify(repo.name)}`,
      });
    }
  })
  .readonly();

export const CodingWorkspaceSchema = z
  .strictObject({
    repos: z
      .array(CodingRepoSchema)
      .readonly()
      .default(() => []),
  })
  .superRefine((workspace, ctx) => {
    const names = workspace.repos.map((repo) => repo.name);
    if (names.length !== new Set(names).size) {
      ctx.addIssue({ code: "custom", message: "each repository has a name of its own" });
    }
  })
  .readonly();

export const CodingOutputSchema = z
  .strictObject({
    name: z.string().min(1),
    path: z.string().min(1),
  })
  .superRefine((output, ctx) => {
    const outside = outsideWorkspace(output.path);
    if (outside !== null) {
      ctx.addIssue({ code: "custom", path: ["path"], message: outside });
    }
  })
  .readonly();

export const CodingPublicationSchema = z
  .strictObject({
    enabled: z.boolean().default(false),
    baseBranch: z.string().nullable().default(null),
  })
  .readonly();

export const CodingSinkSchema = z
  .strictObject({
    kind: z.enum(["prefix", "urls"]).default("prefix"),
    urls: z.record(z.string(), z.string()).default(() => ({})),
  })
  .superRefine((sink, ctx) => {
    if ((sink.kind === "urls") !== Object.keys(sink.urls).length > 0) {
      ctx.addIssue({ code: "custom", message: "a sink of `urls` names at least one upload, and only it does" });
    }
  })
  .readonly();

const schemaChecker = new Ajv2020({ strict: false });

export const CodingSpecSchema = z
  .strictObject({
    version: z.literal(CODING_VERSION).default(CODING_VERSION),
    taskId: z.string().min(1),
    workspace: CodingWorkspaceSchema.default(() => ({ repos: [] })),
    outputs: z
      .array(CodingOutputSchema)
      .readonly()
      .default(() => []),
    outputSchema: z.record(z.string(), z.unknown()).nullable().default(null),
    publication: CodingPublicationSchema.default(() => ({ enabled: false, baseBranch: null })),
    sink: CodingSinkSchema.default(() => ({ kind: "prefix" as const, urls: {} })),
  })
  .superRefine((spec, ctx) => {
    if (spec.outputSchema !== null) {
      const bytes = new TextEncoder().encode(JSON.stringify(spec.outputSchema)).length;
      if (bytes > OUTPUT_SCHEMA_MAX_BYTES) {
        ctx.addIssue({
          code: "custom",
          path: ["outputSchema"],
          message: `the output schema is larger than ${OUTPUT_SCHEMA_MAX_BYTES} bytes`,
        });
      } else if (!schemaChecker.validateSchema(spec.outputSchema)) {
        ctx.addIssue({
          code: "custom",
          path: ["outputSchema"],
          message: `the output schema is not a JSON Schema: ${schemaChecker.errorsText(schemaChecker.errors)}`,
        });
      }
    }
    const names = spec.outputs.map((output) => output.name);
    if (names.length !== new Set(names).size) {
      ctx.addIssue({ code: "custom", message: "each output has a name of its own" });
    }
  })
  .readonly();
export type CodingSpec = z.infer<typeof CodingSpecSchema>;

export function workspaceTags(spec: CodingSpec | null): string[] {
  if (spec === null) {
    return [];
  }
  const found: string[] = [];
  for (const repo of spec.workspace.repos) {
    if (isCodingCloneSource(repo.source)) {
      const tag = repoTag(repo.source.url);
      if (tag !== null) {
        found.push(tag);
      }
    }
  }
  return normalTags(found);
}

export const TURN_LOST = "turn_lost";

export const SPEC_KEYS: readonly string[] = ["codeSandbox", "code_sandbox", "coding"];

export function isCodingRequest(request: Readonly<Record<string, unknown>> | null | undefined): boolean {
  const agent = request?.["agent"];
  if (typeof agent !== "object" || agent === null || Array.isArray(agent)) {
    return false;
  }
  const spec = agent as Record<string, unknown>;
  return SPEC_KEYS.some((key) => spec[key] !== undefined && spec[key] !== null);
}

export const OWN_LOOP = INTERNAL_HARNESS_NAME;
/** The Pi adapter's registered harness name (packages/harnesses/src/index.ts). */
export const PI_HARNESS = "pi";

/**
 * How a running turn takes input that arrives before it ends (R1, R8-R12).
 * `live`: the turn takes the input now as an inject or redirect.
 * `next_turn`: the turn takes no mid-turn input; a direct steer falls back to the next
 * turn (or is refused when asked), and promoting a queued message is refused with `not_steerable`.
 */
export const SteerDelivery = {
  Live: "live",
  NextTurn: "next_turn",
} as const;
export type SteerDelivery = (typeof SteerDelivery)[keyof typeof SteerDelivery];

/** Why a known or unknown harness has no live steering. */
export const SteerDeferral = {
  /** A registered adapter whose live mode has not been verified yet (Claude Code, Pi). */
  Unverified: "unverified",
  /** A harness ID this build does not know. */
  Unknown: "unknown",
} as const;
export type SteerDeferral = (typeof SteerDeferral)[keyof typeof SteerDeferral];

/** One decision shared by direct steering, promotion and availability checks. */
export type SteerCapability =
  | { readonly kind: typeof SteerDelivery.Live; readonly harness: string }
  | { readonly kind: typeof SteerDelivery.NextTurn; readonly harness: string; readonly reason: SteerDeferral };

/** Every harness this build ships: the built-in loop and the five registered adapters. */
const STEER_DELIVERY: ReadonlyMap<string, SteerDelivery> = new Map<string, SteerDelivery>([
  [OWN_LOOP, SteerDelivery.Live],
  [HarnessId.Codex, SteerDelivery.Live],
  [HarnessId.Antigravity, SteerDelivery.Live],
  [HarnessId.Grok, SteerDelivery.Live],
  [HarnessId.ClaudeCode, SteerDelivery.NextTurn],
  [PI_HARNESS, SteerDelivery.NextTurn],
]);

function requestedHarness(request: Readonly<Record<string, unknown>> | null | undefined): string {
  if (!isCodingRequest(request)) {
    return OWN_LOOP;
  }
  const agent = (request?.["agent"] ?? {}) as Record<string, unknown>;
  const harness = agent["harness"];
  return typeof harness === "string" && harness !== "" ? harness : OWN_LOOP;
}

export function steerCapability(
  request: Readonly<Record<string, unknown>> | null | undefined,
  resolvedHarness?: string | null,
): SteerCapability {
  const harness = resolvedHarness ? resolvedHarness : requestedHarness(request);
  const delivery = STEER_DELIVERY.get(harness);
  if (delivery === SteerDelivery.Live) {
    return { kind: SteerDelivery.Live, harness };
  }
  return {
    kind: SteerDelivery.NextTurn,
    harness,
    reason: delivery === undefined ? SteerDeferral.Unknown : SteerDeferral.Unverified,
  };
}
