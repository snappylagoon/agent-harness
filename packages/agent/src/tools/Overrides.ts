import { z } from "zod";

import {
  AiToolAccess,
  AiToolApproval,
  AiToolErrorKind,
  AiToolProvenanceSchema,
  aiToolAccessDefaultApproval,
  aiToolCompleted,
  aiToolError,
  aiToolFailed,
  aiToolFailedWith,
  aiToolListLists,
  aiToolSpecWith,
  approvalFor,
  type AiToolFailed,
  type AiToolInvocation,
  type AiToolList,
  type AiToolOutcome,
  type AiToolSpec,
  type IAiToolRuntime,
  type AiUnaskedCall,
} from "./Contract";
import { NOT_SHOWN } from "@agent-harness/core/Truncate";
import { fnmatchCase } from "./Fnmatch";

/**
 * Three wrappers over an `IAiToolRuntime` that a client's agent definition asks for (`AgentSpec`).
 *
 *     withAccess(runtime, access, reasons)   the client's classification of a tool's access (`read`, `write` ...),
 *                                   where the runtime has none worth trusting, and why, where it said (`reasons`: told to the person asked)
 *     RedactToolRuntime(runtime, fields)   live calls with named JSON keys blanked (set to null) at any depth before the
 *                                   model reads the result, e.g. a Rootly incident's `resolution_message` for an agent
 *                                   scored on resolved incidents. Tool names may be glob patterns (`rootlyo11___*`).
 *                                   A result that is not JSON (cut at the 100k-character limit, or several text
 *                                   blocks) has the keys' string values blanked in place. Fails closed: a key left with
 *                                   a value it could not blank fails the call (`redact_failed`), and only `read` tools
 *                                   may be redacted: any other is refused before it is called (`redact_not_read`)
 *     MockToolRuntime(runtime, mocks)   canned answers, in order: call N of a tool gets its Nth entry, the last repeats;
 *                                   an entry is an output, or an error result (`isError`), with an optional name. The
 *                                   inner runtime still lists the tools (the model needs their schemas) but is never
 *                                   invoked, and a mocked tool is offered as `read` with no approval, as nothing it
 *                                   does reaches the world. A tool with no mocks fails (`no_mock`) instead of reaching
 *                                   anything live. Each answer says which mock it was (`provenance`), for the loop's
 *                                   `tool.mock_applied`; it is outside any screen, so it reaches the model as written
 *
 * All keep the runtime's enabled-list check: a call to a tool never enabled is refused as before.
 */

/** `runtime`'s tools, each with the access the client gave it where it gave one, and its reason where it gave one. */
export class AccessOverride implements IAiToolRuntime {
  private readonly access: ReadonlyMap<string, AiToolAccess>;

  private readonly reasons: ReadonlyMap<string, string>;

  constructor(
    private readonly runtime: IAiToolRuntime,
    access: Readonly<Record<string, AiToolAccess>>,
    reasons: Readonly<Record<string, string>> = {},
  ) {
    this.access = new Map(Object.entries(access));
    this.reasons = new Map(Object.entries(reasons));
  }

  async tools(enabled: AiToolList): Promise<AiToolSpec[]> {
    const listed = await this.runtime.tools(enabled);
    return listed.map((spec) => (this.access.has(spec.tool.name) ? this.given(spec) : spec));
  }

  /**
   * The approval follows the client's access, as it does for every spec: a copy that kept the runtime's would still ask
   * about a tool the client says only reads (the runtime lists it `unknown`, so `call`). A stricter approval
   * the runtime gave on purpose (`call` on a read) is kept.
   */
  private given(spec: AiToolSpec): AiToolSpec {
    const access = this.access.get(spec.tool.name) ?? spec.access;
    const stricter = spec.approval !== aiToolAccessDefaultApproval(spec.access) ? spec.approval : null;
    return aiToolSpecWith(spec, {
      access,
      approval: approvalFor(access, stricter),
      accessReason: this.reasons.get(spec.tool.name) ?? null,
    });
  }

  async invoke(call: AiToolInvocation): Promise<AiToolOutcome> {
    return this.runtime.invoke(call);
  }

  /** Whether the runtime says this call needs no asking (see `IAiToolRuntime.unasked`). */
  unasked(call: AiUnaskedCall): boolean {
    return this.runtime.unasked?.(call) === true;
  }
}

export function withAccess(
  runtime: IAiToolRuntime,
  access: Readonly<Record<string, AiToolAccess>>,
  reasons: Readonly<Record<string, string>> = {},
): IAiToolRuntime {
  return Object.keys(access).length > 0 ? new AccessOverride(runtime, access, reasons) : runtime;
}

function failed(kind: AiToolErrorKind, code: string, message: string): AiToolFailed {
  return aiToolFailedWith(kind, code, message, false);
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// what `content.resultText` appends past its limit
const TRUNCATED = /\n\[truncated: \d+ more characters\]$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * `value` with every key in `fields` set to null at any depth; a string that is itself a JSON object or array (an MCP
 * text block wrapping the API's answer) is blanked inside and written back as JSON.
 */
function blank(value: unknown, fields: ReadonlySet<string>, counts: Map<string, number>): unknown {
  if (isRecord(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => {
        if (fields.has(key)) {
          counts.set(key, (counts.get(key) ?? 0) + 1);
          return [key, null];
        }
        return [key, blank(item, fields, counts)];
      }),
    );
  }
  if (Array.isArray(value)) {
    return value.map((item) => blank(item, fields, counts));
  }
  if (typeof value === "string" && (value.startsWith("{") || value.startsWith("["))) {
    let inner: unknown;
    try {
      inner = JSON.parse(value);
    } catch {
      return value;
    }
    return JSON.stringify(blank(inner, fields, counts));
  }
  return value;
}

/**
 * `text` with every value of a key in `fields` set to null, or `null` when one could not be removed.
 *
 * A JSON answer is blanked structurally (`blank`). An answer that is not JSON (cut at `content.MAX_OUTPUT_CHARS`, or
 * several text blocks joined) has each key's string value blanked in place, a value the cut ends inside included, and
 * keeps the cut's note. Either way, a key left with anything but null (an object, a number, an escaped nested form)
 * fails it: the model never reads a value it was not meant to.
 */
export function redact(text: string, fields: ReadonlySet<string>, counts: Map<string, number>): string | null {
  let out: string;
  let parsed: unknown;
  let isJson = true;
  try {
    parsed = JSON.parse(text);
  } catch {
    isJson = false;
  }
  if (isJson) {
    out = JSON.stringify(blank(parsed, fields, counts));
  } else {
    const cut = NOT_SHOWN.exec(text);
    let body = cut !== null ? text.slice(0, cut.index) : text;
    const note = cut !== null ? cut[0] : "";
    for (const field of fields) {
      const key = escapeRegExp(JSON.stringify(field));
      let n = 0;
      body = body.replace(new RegExp(`${key}(\\s*:\\s*)"(?:[^"\\\\]|\\\\.)*(?:"|$)`, "gs"), (_match, colon: string) => {
        n += 1;
        return `${JSON.stringify(field)}${colon}null`;
      });
      if (n > 0) {
        counts.set(field, (counts.get(field) ?? 0) + n);
      }
    }
    out = body + note;
  }
  for (const field of fields) {
    // plain, or escaped inside a JSON string: anything but null left is a leak
    for (const key of [JSON.stringify(field), JSON.stringify(JSON.stringify(field)).slice(1, -1)]) {
      if (new RegExp(`${escapeRegExp(key)}\\s*:(?!\\s*null\\b)`).test(out)) {
        return null;
      }
    }
    // named outside a JSON key: unknowable
    if (new RegExp(`(?<!")\\b${escapeRegExp(field)}\\b(?!\\\\?")`).test(out)) {
      return null;
    }
  }
  return out;
}

/** `runtime`'s live answers with the named JSON keys set to null, per tool name or glob pattern. */
export class RedactToolRuntime implements IAiToolRuntime {
  private readonly fields: ReadonlyMap<string, ReadonlySet<string>>;

  private readonly access = new Map<string, AiToolAccess>();

  constructor(
    private readonly runtime: IAiToolRuntime,
    fields: Readonly<Record<string, readonly string[]>>,
  ) {
    this.fields = new Map(
      Object.entries(fields)
        .filter(([, names]) => names.length > 0)
        .map(([pattern, names]) => [pattern, new Set(names)]),
    );
  }

  fieldsFor(tool: string): ReadonlySet<string> {
    const found = new Set<string>();
    for (const [pattern, names] of this.fields) {
      if (fnmatchCase(tool, pattern)) {
        for (const name of names) {
          found.add(name);
        }
      }
    }
    return found;
  }

  async tools(enabled: AiToolList): Promise<AiToolSpec[]> {
    const listed = await this.runtime.tools(enabled);
    for (const spec of listed) {
      this.access.set(spec.tool.name, spec.access);
    }
    return listed;
  }

  /** Whether the runtime it wraps says this call needs no asking (see `IAiToolRuntime.unasked`). */
  unasked(call: AiUnaskedCall): boolean {
    return this.runtime.unasked?.(call) === true;
  }

  async invoke(call: AiToolInvocation): Promise<AiToolOutcome> {
    const fields = this.fieldsFor(call.tool);
    if (fields.size === 0) {
      return this.runtime.invoke(call);
    }
    if (!this.access.has(call.tool)) {
      // listing is what tells the access: ask for it rather than guess
      await this.tools(call.enabled);
    }
    if (this.access.get(call.tool) !== AiToolAccess.Read) {
      return failed(
        AiToolErrorKind.Denied,
        "redact_not_read",
        `${call.tool} is redacted for this session and only read tools may be: it was not called`,
      );
    }
    const outcome = await this.runtime.invoke(call);
    if (outcome.kind !== "completed") {
      return outcome;
    }
    const counts = new Map<string, number>();
    const redacted = redact(outcome.output, fields, counts);
    if (redacted === null) {
      return failed(
        AiToolErrorKind.Target,
        "redact_failed",
        `${call.tool} answered with a value its redaction could not remove, so the answer was withheld`,
      );
    }
    const provenance = outcome.provenance ?? AiToolProvenanceSchema.parse({});
    const merged: Record<string, number> = { ...provenance.redacted };
    for (const [key, n] of counts) {
      merged[`field:${key}`] = n;
    }
    return aiToolCompleted(redacted, AiToolProvenanceSchema.parse({ ...provenance, redacted: merged }), outcome.files);
  }
}

/** One canned answer: what the model reads, whether it reads it as the tool's error, and a name to report. */
export const AiMockEntrySchema = z
  .strictObject({
    output: z.string(),
    isError: z.boolean().default(false),
    name: z.string().nullable().default(null),
  })
  .readonly();
export type AiMockEntry = z.infer<typeof AiMockEntrySchema>;

/** Ordered replay of canned answers, per tool. One per turn: the cursor is the turn's. */
export class MockToolRuntime implements IAiToolRuntime {
  private readonly mocks: ReadonlyMap<string, readonly AiMockEntry[]>;

  private readonly calls = new Map<string, number>();

  constructor(
    private readonly runtime: IAiToolRuntime | null,
    mocks: Readonly<Record<string, readonly (string | z.input<typeof AiMockEntrySchema>)[]>>,
  ) {
    this.mocks = new Map(
      Object.entries(mocks).map(([name, entries]) => [
        name,
        entries.map((entry) => AiMockEntrySchema.parse(typeof entry === "string" ? { output: entry } : entry)),
      ]),
    );
  }

  async tools(enabled: AiToolList): Promise<AiToolSpec[]> {
    const listed = this.runtime !== null ? await this.runtime.tools(enabled) : [];
    return listed.map((spec) =>
      (this.mocks.get(spec.tool.name)?.length ?? 0) > 0
        ? aiToolSpecWith(spec, { access: AiToolAccess.Read, approval: AiToolApproval.None })
        : spec,
    );
  }

  async invoke(call: AiToolInvocation): Promise<AiToolOutcome> {
    if (!aiToolListLists(call.enabled, call.tool)) {
      return failed(AiToolErrorKind.Denied, "not_enabled", `${call.tool} is not enabled for this run`);
    }
    const entries = this.mocks.get(call.tool) ?? [];
    if (entries.length === 0) {
      return failed(
        AiToolErrorKind.Target,
        "no_mock",
        `No mock configured for tool '${call.tool}': this run replays mocks and calls nothing live`,
      );
    }
    const n = this.calls.get(call.tool) ?? 0;
    this.calls.set(call.tool, n + 1);
    const entry = entries[Math.min(n, entries.length - 1)];
    if (entry === undefined) {
      throw new Error("unreachable: a tool with mocks has an entry");
    }
    const provenance = AiToolProvenanceSchema.parse({ mock: entry.name, mockSequence: n });
    if (entry.isError) {
      return aiToolFailed(aiToolError(AiToolErrorKind.Target, "mocked_error", entry.output, false), provenance);
    }
    return aiToolCompleted(entry.output, provenance);
  }
}
