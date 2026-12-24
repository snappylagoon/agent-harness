import { z } from "zod";

import { repr } from "./Base";
import { TEXT_SOURCE_KINDS, TextSourceKind, isDisplayOnlyTextSource } from "@agent-harness/protocol/TextSourceKind";
import { AiCallerSchema, type AiCaller } from "./Caller";
import { CONTEXT_REFERENCE_KINDS } from "./ContextReferenceKind";
import {
  DOCUMENT_NAME,
  AiFileMedium,
  documentNameFrom,
  mediaTypeFor,
  mediaTypeForPath,
  type MediaType,
} from "./Media";



export class AiRole {
  private static readonly roles = new Map<string, AiRole>();

  static readonly SYSTEM: AiRole = new AiRole("system", true);
  static readonly USER: AiRole = new AiRole("user", true);
  static readonly ASSISTANT: AiRole = new AiRole("assistant", true);
  static readonly TOOL: AiRole = new AiRole("tool", true);

  readonly value: string;
  readonly sent: boolean;

  private constructor(value: string, sent: boolean) {
    if (AiRole.roles.has(value)) {
      throw new Error(`role ${repr(value)} exists; look it up with AiRole.of(${repr(value)})`);
    }
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(value) || value !== value.toLowerCase()) {
      throw new Error(`a role is one lowercase word, not ${repr(value)}`);
    }
    this.value = value;
    this.sent = sent;
    AiRole.roles.set(value, this);
    Object.freeze(this);
  }

  static register(value: string): AiRole {
    const existing = AiRole.roles.get(value);
    if (existing !== undefined) {
      if (existing.sent) {
        throw new Error(`${repr(value)} is a core role; a registered role is never sent`);
      }
      return existing;
    }
    return new AiRole(value, false);
  }

  static of(value: string): AiRole {
    const role = AiRole.roles.get(value);
    if (role === undefined) {
      throw new Error(`no role ${repr(value)}; known: ${repr([...AiRole.roles.keys()].sort())}`);
    }
    return role;
  }

  static all(): readonly AiRole[] {
    return [...AiRole.roles.values()];
  }

  static [Symbol.iterator](): Iterator<AiRole> {
    return AiRole.all()[Symbol.iterator]();
  }

  toString(): string {
    return this.value;
  }

  toJSON(): string {
    return this.value;
  }
}

export const AiRoleSchema = z.union([z.custom<AiRole>((value) => value instanceof AiRole), z.string()]).transform((value, ctx): AiRole => {
  if (value instanceof AiRole) {
    return value;
  }
  try {
    return AiRole.of(value);
  } catch (error) {
    ctx.issues.push({ code: "custom", message: (error as Error).message, input: value });
    return z.NEVER;
  }
});

export const AiContentKind = {
  Text: "text",
  Reasoning: "reasoning",
  ToolUse: "tool_use",
  ToolResult: "tool_result",
  File: "file",
  Embedding: "embedding",
  CachePoint: "cache_point",
  Extension: "extension",
} as const;
export type AiContentKind = (typeof AiContentKind)[keyof typeof AiContentKind];


export const AiTextSourceSchema = z.strictObject({ kind: z.enum(TEXT_SOURCE_KINDS), name: z.string().min(1) }).readonly();
export type AiTextSource = z.infer<typeof AiTextSourceSchema>;

export const AiTextSchema = z
  .strictObject({
    kind: z.literal("text").default("text"),
    text: z.string(),
    source: AiTextSourceSchema.optional(),
  })
  .readonly();
export type AiText = z.infer<typeof AiTextSchema>;

export const AiReasoningSchema = z
  .strictObject({
    kind: z.literal("reasoning").default("reasoning"),
    text: z.string().default(""),
    signature: z.string().nullable().default(null),
    redactedData: z.string().nullable().default(null),
    origin: z.string().min(1).nullable().default(null),
  })
  .superRefine((part, ctx) => {
    if (!part.text && part.redactedData === null && part.signature === null) {
      ctx.addIssue({
        code: "custom",
        message: "a reasoning block carries text, a signature or redacted data; this one carries none",
      });
    }
  })
  .readonly();
export type AiReasoning = z.infer<typeof AiReasoningSchema>;

export const AiToolUseSchema = z
  .strictObject({
    kind: z.literal("tool_use").default("tool_use"),
    toolUseId: z.string().min(1),
    name: z.string().min(1),
    input: z.record(z.string(), z.unknown()).default(() => ({})),
  })
  .readonly();
export type AiToolUse = z.infer<typeof AiToolUseSchema>;

export const AiToolResultSchema = z
  .strictObject({
    kind: z.literal("tool_result").default("tool_result"),
    toolUseId: z.string().min(1),
    output: z.string(),
    isError: z.boolean().default(false),
  })
  .readonly();
export type AiToolResult = z.infer<typeof AiToolResultSchema>;

export const AiEmbeddingSchema = z
  .strictObject({
    kind: z.literal("embedding").default("embedding"),
    vector: z.array(z.number()).min(1).readonly(),
  })
  .readonly();
export type AiEmbedding = z.infer<typeof AiEmbeddingSchema>;

export const AiCacheTtl = { FiveMinutes: "5m", OneHour: "1h" } as const;
export type AiCacheTtl = (typeof AiCacheTtl)[keyof typeof AiCacheTtl];
export const AI_CACHE_TTLS = [AiCacheTtl.FiveMinutes, AiCacheTtl.OneHour] as const;

export const AiCachePointSchema = z
  .strictObject({
    kind: z.literal("cache_point").default("cache_point"),
    ttl: z.enum(AI_CACHE_TTLS).optional(),
  })
  .readonly();
export type AiCachePoint = z.infer<typeof AiCachePointSchema>;


export const MAX_INLINE_FILE_BYTES = 32 * 1024 * 1024;

const URI = /^[a-z][a-z0-9+.-]*:\/\/\S+$/i;
const DATA_URI = /^data:(?<mediaType>[^;,]+)(?<params>(?:;[^;,]+)*?);base64,(?<data>.+)$/s;
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

export function decodeBase64(text: string): Uint8Array | null {
  if (!BASE64.test(text)) {
    return null;
  }
  return new Uint8Array(Buffer.from(text, "base64"));
}

export const AiUriSchema = z
  .strictObject({
    kind: z.literal("uri").default("uri"),
    uri: z.string(),
  })
  .superRefine((source, ctx) => {
    if (!URI.test(source.uri)) {
      ctx.addIssue({
        code: "custom",
        message: `file uri ${repr(source.uri)} needs a scheme, such as https:// or s3://`,
      });
    }
  })
  .readonly();
export type AiUri = z.infer<typeof AiUriSchema>;

export const AiBytesSchema = z
  .strictObject({
    kind: z.literal("bytes").default("bytes"),
    data: z
      .preprocess((value, ctx): unknown => {
        if (typeof value !== "string") {
          return value;
        }
        const decoded = decodeBase64(value);
        if (decoded === null) {
          ctx.issues.push({ code: "custom", message: "inline file data is not valid base64", input: value });
          return z.NEVER;
        }
        return decoded;
      }, z.instanceof(Uint8Array))
      .refine((data) => data.length >= 1, "inline file data must not be empty"),
  })
  .superRefine((source, ctx) => {
    if (source.data.length > MAX_INLINE_FILE_BYTES) {
      ctx.addIssue({
        code: "custom",
        message: `inline file is ${source.data.length} bytes; the ceiling is ${MAX_INLINE_FILE_BYTES}`,
      });
    }
  })
  .readonly();
export type AiBytes = z.infer<typeof AiBytesSchema>;

export function aiBytesSize(source: AiBytes): number {
  return source.data.length;
}

export const AiProviderFileSchema = z
  .strictObject({
    kind: z.literal("provider_file").default("provider_file"),
    provider: z.string().min(1),
    fileId: z.string().min(1),
  })
  .readonly();
export type AiProviderFile = z.infer<typeof AiProviderFileSchema>;

export const AiStoredFileSchema = z
  .strictObject({
    kind: z.literal("stored_file").default("stored_file"),
    fileId: z.string().min(1),
    sha256: z.string().regex(/^[0-9a-f]{64}$/, "a stored file's sha256 is 64 lower-case hex characters"),
  })
  .readonly();
export type AiStoredFile = z.infer<typeof AiStoredFileSchema>;

export const AiFileSourceSchema = z.discriminatedUnion("kind", [AiUriSchema, AiBytesSchema, AiProviderFileSchema, AiStoredFileSchema]);

const NAMED_MEDIA: ReadonlySet<AiFileMedium> = new Set([AiFileMedium.Text, AiFileMedium.File]);

export const AiFileSchema = z
  .strictObject({
    kind: z.literal("file").default("file"),
    mediaType: z.string().transform((value, ctx): string => {
      try {
        return mediaTypeFor(value).mediaType;
      } catch (error) {
        ctx.issues.push({ code: "custom", message: (error as Error).message, input: value });
        return z.NEVER;
      }
    }),
    source: AiFileSourceSchema,
    name: z.string().nullable().default(null),
  })
  .superRefine((file, ctx) => {
    const medium = mediaTypeFor(file.mediaType).medium;
    if (!NAMED_MEDIA.has(medium)) {
      return;
    }
    if (file.name === null) {
      const noun = medium === AiFileMedium.File ? "document" : medium;
      ctx.addIssue({ code: "custom", message: `a ${noun} file needs a name; see documentNameFrom()` });
    } else if (!DOCUMENT_NAME.test(file.name)) {
      ctx.addIssue({
        code: "custom",
        message: `file name ${repr(file.name)} may use letters, digits, single spaces, hyphens, parentheses and brackets`,
      });
    }
  })
  .readonly();
export type AiFile = z.infer<typeof AiFileSchema>;

export function aiFileRow(file: AiFile): MediaType {
  return mediaTypeFor(file.mediaType);
}

export function aiFileMedium(file: AiFile): AiFileMedium {
  return aiFileRow(file).medium;
}

export function aiFileFormat(file: AiFile): string {
  return aiFileRow(file).format;
}

function defaultName(entry: MediaType, name: string | null | undefined, filename: string | null): string | null {
  if (name !== null && name !== undefined) {
    return name;
  }
  if (!NAMED_MEDIA.has(entry.medium)) {
    return null;
  }
  return filename ? documentNameFrom(filename) : "document";
}

export function aiFileFromUri(uri: string, options: { mediaType?: string; name?: string } = {}): AiFile {
  const entry = options.mediaType ? mediaTypeFor(options.mediaType) : mediaTypeForPath(uri);
  return AiFileSchema.parse({
    mediaType: entry.mediaType,
    source: { kind: "uri", uri },
    name: defaultName(entry, options.name, uri),
  });
}

export function aiFileFromDataUri(dataUri: string, options: { name?: string } = {}): AiFile {
  const match = DATA_URI.exec(dataUri);
  if (match?.groups === undefined) {
    throw new Error("expected a data URI of the form data:<media type>;base64,<payload>");
  }
  const data = decodeBase64(match.groups.data ?? "");
  if (data === null) {
    throw new Error("data URI payload is not valid base64");
  }
  const entry = mediaTypeFor(match.groups.mediaType ?? "");
  return AiFileSchema.parse({
    mediaType: entry.mediaType,
    source: { kind: "bytes", data },
    name: defaultName(entry, options.name, null),
  });
}


export type AiExtension = {
  readonly kind: "extension";
  readonly type: string;
};

const EXTENSION_TYPES = new Map<string, z.ZodType<AiExtension>>();

export function defineExtension<const N extends string, S extends z.ZodRawShape>(type: N, shape: S) {
  if (!type) {
    throw new Error("an extension must name its type");
  }
  const known = EXTENSION_TYPES.get(type);
  if (known !== undefined) {
    throw new Error(`extension type ${repr(type)} is already registered`);
  }
  const schema = z
    .strictObject({
      kind: z.literal("extension").default("extension"),
      type: z.literal(type).default(type),
      ...shape,
    })
    .readonly();
  EXTENSION_TYPES.set(type, schema as unknown as z.ZodType<AiExtension>);
  return {
    type,
    schema,
    is: (part: AiContent): part is z.infer<typeof schema> & AiExtension => part.kind === "extension" && part.type === type,
  };
}

export const AiExtensionSchema = z.looseObject({ kind: z.literal("extension"), type: z.string() }).transform(
  (data, ctx): AiExtension => {
    const registered = EXTENSION_TYPES.get(data.type);
    if (registered === undefined) {
      ctx.issues.push({
        code: "custom",
        message: `no extension type ${repr(data.type)}; known: ${repr([...EXTENSION_TYPES.keys()].sort())}`,
        input: data,
      });
      return z.NEVER;
    }
    const result = registered.safeParse(data);
    if (!result.success) {
      for (const issue of result.error.issues) {
        ctx.issues.push({ code: "custom", message: issue.message, path: issue.path, input: data });
      }
      return z.NEVER;
    }
    return result.data;
  },
);


export type AiContent =
  | AiText
  | AiReasoning
  | AiToolUse
  | AiToolResult
  | AiFile
  | AiEmbedding
  | AiCachePoint
  | AiExtension;

const CONTENT_SCHEMAS: Readonly<Record<AiContentKind, z.ZodType<AiContent, unknown>>> = {
  text: AiTextSchema,
  reasoning: AiReasoningSchema,
  tool_use: AiToolUseSchema,
  tool_result: AiToolResultSchema,
  file: AiFileSchema as unknown as z.ZodType<AiContent, unknown>,
  embedding: AiEmbeddingSchema,
  cache_point: AiCachePointSchema,
  extension: AiExtensionSchema,
};

function contentKind(value: unknown): string | null {
  const kind = typeof value === "object" && value !== null ? (value as { kind?: unknown }).kind : undefined;
  return typeof kind === "string" ? kind : null;
}

export const AiContentSchema: z.ZodType<AiContent, unknown> = z.unknown().transform((value, ctx): AiContent => {
  const kind = contentKind(value);
  const schema = kind !== null && Object.hasOwn(CONTENT_SCHEMAS, kind) ? CONTENT_SCHEMAS[kind as AiContentKind] : null;
  if (schema === null) {
    ctx.issues.push({ code: "custom", message: `unknown content kind ${repr(kind)}`, input: value });
    return z.NEVER;
  }
  const result = schema.safeParse(value);
  if (!result.success) {
    for (const issue of result.error.issues) {
      ctx.issues.push({ code: "custom", message: issue.message, path: issue.path, input: value });
    }
    return z.NEVER;
  }
  return result.data;
});

const SENT_ROLES: ReadonlySet<AiRole> = new Set([AiRole.SYSTEM, AiRole.USER, AiRole.ASSISTANT, AiRole.TOOL]);

const ALLOWED_ROLES: Readonly<Record<AiContentKind, ReadonlySet<AiRole>>> = {
  text: SENT_ROLES,
  reasoning: new Set([AiRole.ASSISTANT]),
  tool_use: new Set([AiRole.ASSISTANT]),
  tool_result: new Set([AiRole.TOOL]),
  file: new Set([AiRole.USER, AiRole.TOOL, AiRole.ASSISTANT]),
  embedding: new Set([AiRole.ASSISTANT]),
  cache_point: new Set([AiRole.USER, AiRole.TOOL, AiRole.ASSISTANT]),
  extension: new Set(),
};
const UNSENT_KINDS: ReadonlySet<string> = new Set([AiContentKind.Text, AiContentKind.Extension]);

export const AiContextReferenceSchema = z
  .strictObject({
    kind: z.enum(CONTEXT_REFERENCE_KINDS),
    id: z.string().min(1),
    label: z.string().optional(),
  })
  .readonly();
export type AiContextReference = z.infer<typeof AiContextReferenceSchema>;

const MESSAGE_ID_SCHEMA = z.string().min(1).nullable().default(null);
const MESSAGE_CALLER_SCHEMA = AiCallerSchema.nullable().default(null);

export const AiMessageSchema = z
  .strictObject({
    id: MESSAGE_ID_SCHEMA,
    role: AiRoleSchema,
    content: z.array(AiContentSchema).min(1).readonly(),
    caller: MESSAGE_CALLER_SCHEMA,
    references: z.array(AiContextReferenceSchema).readonly().optional(),
  })
  .superRefine((message, ctx) => {
    for (const part of message.content) {
      const allowed = message.role.sent
        ? ALLOWED_ROLES[part.kind].has(message.role)
        : UNSENT_KINDS.has(part.kind);
      if (!allowed) {
        ctx.addIssue({
          code: "custom",
          message: `${repr(part.kind)} content may not appear on a ${repr(message.role.value)} message`,
        });
        return;
      }
    }
    if (message.role === AiRole.TOOL && aiMessageToolResults(message).length === 0) {
      ctx.addIssue({ code: "custom", message: "a tool message carries at least one tool_result" });
      return;
    }
    const ids = aiMessageToolUses(message).map((part) => part.toolUseId);
    if (ids.length !== new Set(ids).size) {
      ctx.addIssue({ code: "custom", message: "tool_use_id must be unique within a message" });
    }
  })
  .readonly();
export type AiMessage = z.infer<typeof AiMessageSchema>;

export function aiMessageFromText(
  role: AiRole,
  text: string,
  options: { id?: string | null; caller?: AiCaller | null } = {},
): AiMessage {
  return AiMessageSchema.parse({
    id: options.id ?? null,
    role,
    content: [{ kind: "text", text }],
    caller: options.caller ?? null,
  });
}

/** The id and the caller are fields of their own: no rule of the message looks at them, so a change parses only that field and shares the content that was already parsed. */
export function aiMessageWithId(message: AiMessage, id: string): AiMessage {
  return Object.freeze({ ...message, id: MESSAGE_ID_SCHEMA.parse(id) });
}

export function aiMessageWithOrigin(message: AiMessage, origin: string): AiMessage {
  if (!message.content.some((part) => part.kind === "reasoning" && part.origin === null)) {
    return message;
  }
  const content = message.content.map((part) => (part.kind === "reasoning" && part.origin === null ? { ...part, origin } : part));
  return AiMessageSchema.parse({ ...message, content });
}

export function aiMessageWithCaller(message: AiMessage, caller: AiCaller | null): AiMessage {
  return Object.freeze({ ...message, caller: MESSAGE_CALLER_SCHEMA.parse(caller) });
}

export function aiMessageWithReferences(message: AiMessage, references: readonly AiContextReference[]): AiMessage {
  if (references.length === 0) {
    if (message.references === undefined) {
      return message;
    }
    const { references: _dropped, ...rest } = message;
    return AiMessageSchema.parse(rest);
  }
  return AiMessageSchema.parse({ ...message, references });
}

export function aiIsNotePart(message: AiMessage, index: number): boolean {
  if (message.role !== AiRole.USER || index >= message.content.length - 1) {
    return false;
  }
  return message.content.slice(0, index + 1).every((part) => part.kind === "text" && part.text.startsWith('<note name="') && part.text.endsWith("</note>"));
}

export function aiMessageSkills(message: AiMessage): readonly AiText[] {
  return message.content.filter((part): part is AiText => part.kind === "text" && part.source?.kind === TextSourceKind.Skill);
}

export function aiMessagePrompts(message: AiMessage): readonly AiText[] {
  return message.content.filter((part): part is AiText => part.kind === "text" && part.source?.kind === TextSourceKind.Prompt);
}

export function aiIsDisplayOnlyPart(part: AiContent): boolean {
  return part.kind === "text" && isDisplayOnlyTextSource(part.source?.kind);
}

export function aiMessageForModel(message: AiMessage): AiMessage {
  const hasDisplayOnly = message.content.some(aiIsDisplayOnlyPart);
  if (!hasDisplayOnly && message.references === undefined) {
    return message;
  }
  const { references: _dropped, ...rest } = message;
  return AiMessageSchema.parse({
    ...rest,
    ...(hasDisplayOnly ? { content: message.content.filter((part) => !aiIsDisplayOnlyPart(part)) } : {}),
  });
}

export function aiMessageText(message: AiMessage): string {
  return message.content
    .filter((part, index): part is AiText => part.kind === "text" && (part.source === undefined || part.source.kind === TextSourceKind.CommandLine) && !aiIsNotePart(message, index))
    .map((part) => part.text)
    .join("\n");
}

export function aiMessageModelText(message: AiMessage): string {
  return message.content
    .filter((part, index): part is AiText => part.kind === "text" && (part.source === undefined || part.source.kind === TextSourceKind.Prompt || part.source.kind === TextSourceKind.Command) && !aiIsNotePart(message, index))
    .map((part) => part.text)
    .join("\n");
}

export function aiMessageSentText(message: AiMessage): string {
  return aiMessageModelText(message) + aiMessageSkills(message).map((part) => part.text).join("");
}

export function aiMessageToolUses(message: AiMessage): readonly AiToolUse[] {
  return message.content.filter((part): part is AiToolUse => part.kind === "tool_use");
}

export function aiMessageToolResults(message: AiMessage): readonly AiToolResult[] {
  return message.content.filter((part): part is AiToolResult => part.kind === "tool_result");
}

export function aiMessageFiles(message: AiMessage): readonly AiFile[] {
  return message.content.filter((part): part is AiFile => part.kind === "file");
}

export function aiMessageCachePoints(message: AiMessage): readonly AiCachePoint[] {
  return message.content.filter((part): part is AiCachePoint => part.kind === "cache_point");
}

export function aiMessageEmbeddings(message: AiMessage): readonly AiEmbedding[] {
  return message.content.filter((part): part is AiEmbedding => part.kind === "embedding");
}

export function aiMessageExtensions<T extends AiExtension>(
  message: AiMessage,
  definition: { readonly is: (part: AiContent) => part is T },
): readonly T[] {
  return message.content.filter(definition.is);
}
