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
import { NOT_SHOWN } from "@agent-harness/core/Authoring";
import { fnmatchCase } from "./Fnmatch";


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

const TRUNCATED = /\n\[truncated: \d+ more characters\]$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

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
    for (const key of [JSON.stringify(field), JSON.stringify(JSON.stringify(field)).slice(1, -1)]) {
      if (new RegExp(`${escapeRegExp(key)}\\s*:(?!\\s*null\\b)`).test(out)) {
        return null;
      }
    }
    if (new RegExp(`(?<!")\\b${escapeRegExp(field)}\\b(?!\\\\?")`).test(out)) {
      return null;
    }
  }
  return out;
}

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

  unasked(call: AiUnaskedCall): boolean {
    return this.runtime.unasked?.(call) === true;
  }

  async invoke(call: AiToolInvocation): Promise<AiToolOutcome> {
    const fields = this.fieldsFor(call.tool);
    if (fields.size === 0) {
      return this.runtime.invoke(call);
    }
    if (!this.access.has(call.tool)) {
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

export const AiMockEntrySchema = z
  .strictObject({
    output: z.string(),
    isError: z.boolean().default(false),
    name: z.string().nullable().default(null),
  })
  .readonly();
export type AiMockEntry = z.infer<typeof AiMockEntrySchema>;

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
