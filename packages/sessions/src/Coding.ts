/**
 * `CodingSpec`: what a turn with a code sandbox adds to its `AgentSpec` (`AgentSpec.codeSandbox`), the same for every
 * client.
 *
 *     const coding = CodingSpecSchema.parse({
 *       taskId: "...",
 *       workspace: { repos: [{ name: "app", ref: "main", source: { kind: "clone", url: "https://...", credentialRef: "control/t/x/git-credential.json" } }] },
 *       outputSchema: { ... },
 *       publication: { enabled: true, baseBranch: "main" },
 *     });
 *
 * Everything a harness already takes from the spec (model, instructions, skills and their files, tools, budget, permissions)
 * stays where it is; this carries only what is new to a coding turn: the repositories to work in and where each comes from,
 * the files to return, the result's schema, whether a change may be proposed, and where the artifacts go. The runtime's
 * host module reads it; the loop never does. Nothing here names a client, and nothing here is a secret: a credential is
 * named by where it is (`credentialRef`), never given. Unknown fields are refused, as everywhere in a spec, and a new field
 * is added optionally, so a spec of an older client still reads.
 */

import Ajv2020 from "ajv/dist/2020";
import { z } from "zod";
import { normalTags, repoTag } from "@agent-harness/core/MemoryTags";
import { INTERNAL_HARNESS_NAME } from "@agent-harness/agent/harness/Internal";

export const CODING_VERSION = 1;
export const MAX_FETCH_REFS = 5;
export const OUTPUT_SCHEMA_MAX_BYTES = 64_000;

/** The non-empty segments of a POSIX path (`PurePosixPath.parts`, leaving out the root). */
function pathParts(path: string): string[] {
  return path.split("/").filter((part) => part !== "" && part !== ".");
}

/** A path relative to the workspace that stays inside it: the problem with `path`, or `null`. */
function outsideWorkspace(path: string): string | null {
  if (path === "" || path.startsWith("/") || path.split("/").includes("..") || path.includes("\\")) {
    return `${JSON.stringify(path)} must be a relative path inside the workspace`;
  }
  return null;
}

/** A repository cloned with a short-lived read credential the caller wrote out of band: the spec names where it is. */
export const CodingCloneSourceSchema = z
  .strictObject({
    kind: z.literal("clone").default("clone"),
    url: z.string().min(1),
    /** Null: a public repository. */
    credentialRef: z.string().min(1).nullable().default(null),
    /** More refs to fetch (pull request heads). */
    fetchRefs: z
      .array(z.string())
      .max(MAX_FETCH_REFS)
      .readonly()
      .default(() => []),
  })
  .readonly();
export type CodingCloneSource = z.infer<typeof CodingCloneSourceSchema>;

/** A repository the caller hands over as a git bundle (`key`, in its artifacts store): no credential anywhere. */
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
    /** Its directory in the workspace. */
    name: z.string().min(1),
    /** What to check out; null: the source's default (a bundle's `branch`). */
    ref: z.string().nullable().default(null),
    /** Whether a change to it is returned (its final bundle). */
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
    /** None: a step with no repository, in an empty directory. */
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

/** A file the turn returns, by the name the caller reads it as. */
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

/** Whether the turn may propose a change (`prepare_pull_request`): it records a proposal, and never publishes. */
export const CodingPublicationSchema = z
  .strictObject({
    enabled: z.boolean().default(false),
    baseBranch: z.string().nullable().default(null),
  })
  .readonly();

/**
 * Where the artifacts go: the runtime's own prefix in the artifacts store (`prefix`), or one presigned upload per artifact
 * (`urls`, by artifact name) for a caller whose store the runtime cannot reach.
 */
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
    /** The caller's id for the task: it names the artifact prefix and the runtime session. */
    taskId: z.string().min(1),
    workspace: CodingWorkspaceSchema.default(() => ({ repos: [] })),
    outputs: z
      .array(CodingOutputSchema)
      .readonly()
      .default(() => []),
    /** Makes `submit_result` available; its result is checked against it. */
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

/**
 * The tags a coding turn's facts carry for its workspace: `repo:owner/name` for each repository cloned from a URL that
 * names one (a bundle names none), normalised. None for a turn without a code sandbox.
 */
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

/** How a coding turn ends when its runtime is lost and it could be neither reattached nor restored. */
export const TURN_LOST = "turn_lost";

/**
 * Where a stored spec keeps it: its name (`codeSandbox`, and `code_sandbox` as a Python-written spec stores it), and the
 * one it had before the rename.
 */
export const SPEC_KEYS: readonly string[] = ["codeSandbox", "code_sandbox", "coding"];

/**
 * Whether a stored turn request (`SessionTurn.request`) is a turn with a code sandbox: its agent spec names one
 * (`codeSandbox`, or `coding` in a spec stored before the rename).
 */
export function isCodingRequest(request: Readonly<Record<string, unknown>> | null | undefined): boolean {
  const agent = request?.["agent"];
  if (typeof agent !== "object" || agent === null || Array.isArray(agent)) {
    return false;
  }
  const spec = agent as Record<string, unknown>;
  return SPEC_KEYS.some((key) => spec[key] !== undefined && spec[key] !== null);
}

/**
 * The coding harnesses that take a message while their turn runs (G32): agent-kit's own loop (`internal`, the sandbox
 * runtime's), at its next boundary as on any other turn. `claude_code` and `pi` run their own loop and read their prompt
 * once; Pi's `--mode rpc` (`steer`) is the first that can, Claude Code's `stream-json` input is not shown to reach the
 * current turn (specs/agent-kit/10-coding-agents-phase0.md, section 8).
 */
export const OWN_LOOP = INTERNAL_HARNESS_NAME;
export const STEERED_MID_TURN: ReadonlySet<string> = new Set([OWN_LOOP]);

/**
 * Whether a running turn applies a steer before it ends: any turn but a coding one, and a coding one only on a harness in
 * `STEERED_MID_TURN`; one that names none runs on agent-kit's own loop (`OWN_LOOP`, the runtime's default), which takes it.
 */
export function takesSteers(request: Readonly<Record<string, unknown>> | null | undefined): boolean {
  if (!isCodingRequest(request)) {
    return true;
  }
  const agent = (request?.["agent"] ?? {}) as Record<string, unknown>;
  const harness = agent["harness"];
  return STEERED_MID_TURN.has(typeof harness === "string" && harness !== "" ? harness : OWN_LOOP);
}
