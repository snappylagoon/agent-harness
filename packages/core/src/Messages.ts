import { z } from "zod";

import { repr } from "./Base";
import { TEXT_SOURCE_KINDS, TextSourceKind, isDisplayOnlyTextSource } from "@agent-harness/protocol/TextSourceKind";
import { AiCallerSchema, type AiCaller } from "./Caller";
import {
  DOCUMENT_NAME,
  AiFileMedium,
  documentNameFrom,
  mediaTypeFor,
  mediaTypeForPath,
  type MediaType,
} from "./Media";

/**
 * `AiMessage` and the `AiContent` union: one exchange, and the parts it carries.
 *
 * The pairing of content kind with role is tighter than either type says alone, and it is enforced here, on
 * construction: a message a provider would reject is unconstructable rather than merely rejected later.
 *
 * Both are extensible by the layers above, and neither extension ever reaches a model:
 *
 * - `AiRole.register("step")` adds a role. Core's four (`system`, `user`, `assistant`, `tool`) are the only ones `sent`;
 *   a registered role never is, and `toChatMessages` skips its messages, so no binding sees them.
 * - `defineExtension` declares a content kind a layer above owns, with its own `type`. A part validated from data
 *   becomes the registered schema's value. It may only appear on a role that is not sent, and such a role carries only
 *   text and extensions.
 */

// ── roles ───────────────────────────────────────────────────────────────────────

/**
 * A message's role: who wrote it. A value type, not a closed enum, so a layer above core can register one; one instance
 * per value, so `role === AiRole.USER` holds wherever it is written. Core's four are `sent`: a model is told them.
 * A registered role never is. `AiRole.all()` (or iterating `AiRole`) yields every role registered so far.
 */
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

  /**
   * A role for a layer above core: never sent to a model. Registering a value twice returns the same role; a core role
   * cannot be registered.
   */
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

  /** The role named `value`. A value no one registered is refused. */
  static of(value: string): AiRole {
    const role = AiRole.roles.get(value);
    if (role === undefined) {
      throw new Error(`no role ${repr(value)}; known: ${repr([...AiRole.roles.keys()].sort())}`);
    }
    return role;
  }

  /** Every role there is: core's four, then the registered, in order. */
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

/** A role, or the name of one that is registered. */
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

// ── content parts ───────────────────────────────────────────────────────────────

/**
 * Where a text part that is not the person's plain words came from, by name (the kinds are `TextSourceKind`): a skill body, a prompt command's expansion
 * (both read by the model, hidden from the person), or the line typed for that command (read by the person, never by the model). Omitted for typed text.
 */
export const AiTextSourceSchema = z.strictObject({ kind: z.enum(TEXT_SOURCE_KINDS), name: z.string().min(1) }).readonly();
export type AiTextSource = z.infer<typeof AiTextSourceSchema>;

/** The words. A `source` marks text the host added (a skill body, a command's expansion: sent to the model, not read as typed) or text for display only (a command's typed line: shown, never sent). */
export const AiTextSchema = z
  .strictObject({
    kind: z.literal("text").default("text"),
    text: z.string(),
    source: AiTextSourceSchema.optional(),
  })
  .readonly();
export type AiText = z.infer<typeof AiTextSchema>;

/**
 * The model's thinking, when `reasoning` is on. Replayed verbatim, never edited.
 *
 * `signature` and `redactedData` are opaque to us: the provider signs its own reasoning and rejects a replay that lost
 * or altered either, so they travel with the block. A block may carry only a signature: Claude's adaptive thinking
 * returns its reasoning signed and hidden unless asked to show a summary, and that block must still be replayed.
 *
 * `origin` is the reasoning family that produced the block (the lab of the model that wrote it: `anthropic`, `zai`,
 * `ollama` ...), stamped by the client when the answer arrives. A replay policy reads it (`reasoning/Adapter.ts`): a
 * block goes back only to the family that wrote it. `null` is a block of unknown origin (a history written before this
 * field, or one an outside client sent): a signed block is taken as its signer's.
 */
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

/** The model asking for one tool call. */
export const AiToolUseSchema = z
  .strictObject({
    kind: z.literal("tool_use").default("tool_use"),
    toolUseId: z.string().min(1),
    name: z.string().min(1),
    input: z.record(z.string(), z.unknown()).default(() => ({})),
  })
  .readonly();
export type AiToolUse = z.infer<typeof AiToolUseSchema>;

/** The answer to exactly one `AiToolUse`, matched by `toolUseId`. */
export const AiToolResultSchema = z
  .strictObject({
    kind: z.literal("tool_result").default("tool_result"),
    toolUseId: z.string().min(1),
    output: z.string(),
    isError: z.boolean().default(false),
  })
  .readonly();
export type AiToolResult = z.infer<typeof AiToolResultSchema>;

/** One vector, the answer to one input part of an embedding call. Response only. */
export const AiEmbeddingSchema = z
  .strictObject({
    kind: z.literal("embedding").default("embedding"),
    vector: z.array(z.number()).min(1).readonly(),
  })
  .readonly();
export type AiEmbedding = z.infer<typeof AiEmbeddingSchema>;

/**
 * The lifetimes a cache point may ask for, as Bedrock Converse spells them (`CachePointBlock.ttl`: `5m | 1h`,
 * https://docs.aws.amazon.com/bedrock/latest/APIReference/API_runtime_CachePointBlock.html). One home for the wire
 * strings: import them, do not write the literal.
 */
export const AiCacheTtl = { FiveMinutes: "5m", OneHour: "1h" } as const;
export type AiCacheTtl = (typeof AiCacheTtl)[keyof typeof AiCacheTtl];
export const AI_CACHE_TTLS = [AiCacheTtl.FiveMinutes, AiCacheTtl.OneHour] as const;

/**
 * A prompt-cache boundary: the provider may cache the request up to here and read it back on a later call that shares
 * the prefix. Request only; a model that takes no cache points refuses it. `ttl` is how long it is kept (unset: the
 * provider's own default, 5 minutes on Bedrock Converse).
 */
export const AiCachePointSchema = z
  .strictObject({
    kind: z.literal("cache_point").default("cache_point"),
    ttl: z.enum(AI_CACHE_TTLS).optional(),
  })
  .readonly();
export type AiCachePoint = z.infer<typeof AiCachePointSchema>;

// ── files: what one is, apart from where it is ──────────────────────────────────

/**
 * The largest inline payload any provider we bind accepts in one request. A binding refines it per medium; this ceiling
 * stops a context from carrying what nobody could send.
 */
export const MAX_INLINE_FILE_BYTES = 32 * 1024 * 1024;

const URI = /^[a-z][a-z0-9+.-]*:\/\/\S+$/i;
const DATA_URI = /^data:(?<mediaType>[^;,]+)(?<params>(?:;[^;,]+)*?);base64,(?<data>.+)$/s;
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

/** Strict base64 to bytes (padding required, no stray characters); `null` when it is not valid base64. */
export function decodeBase64(text: string): Uint8Array | null {
  if (!BASE64.test(text)) {
    return null;
  }
  return new Uint8Array(Buffer.from(text, "base64"));
}

/**
 * A file where it lives: `https://`, `s3://`, `file://`, or any scheme a binding passes through or a resolver fetches.
 * The default source: a pointer keeps the context loggable and cacheable.
 */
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

/**
 * A file inlined. Real bytes in memory (`Uint8Array`); a base64 string is decoded to bytes, so a record written as JSON
 * round-trips. Bounded, because no provider takes more than the ceiling in one request.
 */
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

/** The size of an inline file, in bytes. */
export function aiBytesSize(source: AiBytes): number {
  return source.data.length;
}

/** A file already in one provider's file store. Valid for that provider only; a binding for any other refuses it. */
export const AiProviderFileSchema = z
  .strictObject({
    kind: z.literal("provider_file").default("provider_file"),
    provider: z.string().min(1),
    fileId: z.string().min(1),
  })
  .readonly();
export type AiProviderFile = z.infer<typeof AiProviderFileSchema>;

/**
 * An attachment of a session, by reference: the id of its `session_files` row and the SHA-256 of its bytes. The only kind a
 * session stores for an attachment. No binding takes it: a resolver (`IAiFileResolver`) turns it into bytes or text in the
 * outgoing request, and the stored context keeps the reference (docs/FILES.md).
 */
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

/**
 * A file in a message: what it is (`mediaType`, and the medium derived from it) and where it is (`source`).
 *
 * The medium is never stated, only derived (`aiFileMedium`), so it cannot disagree with the media type. A text or
 * document file carries a `name`, because Converse requires one and every other provider has a place for it.
 */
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

/** The table row of a file's media type. */
export function aiFileRow(file: AiFile): MediaType {
  return mediaTypeFor(file.mediaType);
}

/** What the file is to a model: derived from its media type. */
export function aiFileMedium(file: AiFile): AiFileMedium {
  return aiFileRow(file).medium;
}

/** The short format name providers use: `pdf`, `docx`, `three_gp`. */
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

/** A file by URI, its media type read from the extension unless given. */
export function aiFileFromUri(uri: string, options: { mediaType?: string; name?: string } = {}): AiFile {
  const entry = options.mediaType ? mediaTypeFor(options.mediaType) : mediaTypeForPath(uri);
  return AiFileSchema.parse({
    mediaType: entry.mediaType,
    source: { kind: "uri", uri },
    name: defaultName(entry, options.name, uri),
  });
}

/** A `data:<media type>;base64,<payload>` URI, as inline bytes. */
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

// ── extensions ──────────────────────────────────────────────────────────────────

/** The base of every extension part: a `kind` of `extension` and a registered `type`. */
export type AiExtension = {
  readonly kind: "extension";
  readonly type: string;
};

const EXTENSION_TYPES = new Map<string, z.ZodType<AiExtension>>();

/**
 * Content a layer above core defines: name its `type` and its fields.
 *
 *     const AiDecision = defineExtension("decision", { node: z.string(), outcome: z.string() });
 *     type AiDecision = z.infer<typeof AiDecision.schema>;
 *
 * The schema registers itself, and a part validated from data with `kind: "extension"` is built by the schema its
 * `type` names, so it round-trips through JSON; `is` checks a part. An unregistered `type` is refused, and so is
 * naming a type twice. Never sent to a model: it may only appear on a role that is not `sent`.
 */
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

/** A part with `kind: "extension"`: built by the schema registered for its `type`. */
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

// ── the union ───────────────────────────────────────────────────────────────────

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

/** One content part, dispatched on its `kind`. */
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

// kind -> the sent roles that may carry it. A role that is not sent carries text and extensions only, and an extension
// appears on no sent role.
const ALLOWED_ROLES: Readonly<Record<AiContentKind, ReadonlySet<AiRole>>> = {
  text: SENT_ROLES,
  reasoning: new Set([AiRole.ASSISTANT]),
  tool_use: new Set([AiRole.ASSISTANT]),
  tool_result: new Set([AiRole.TOOL]),
  // a file is sent on user and tool messages, and comes back on an assistant one when the kind of generation is image,
  // audio or video
  file: new Set([AiRole.USER, AiRole.TOOL, AiRole.ASSISTANT]),
  embedding: new Set([AiRole.ASSISTANT]),
  cache_point: new Set([AiRole.USER, AiRole.TOOL, AiRole.ASSISTANT]),
  extension: new Set(),
};
const UNSENT_KINDS: ReadonlySet<string> = new Set([AiContentKind.Text, AiContentKind.Extension]);

/**
 * One exchange: a role and its content, in order.
 *
 * `id` names the message so a tool call, a row or an event can point at it. `AiClient` gives one to every message it
 * generates and to the user message it builds for `text()`; a message the caller builds has none until whoever appends it
 * assigns one. Bindings never send it. `caller` is who it is from (a user message) or for (everything the loop
 * produced): internal, never sent.
 */
export const AiMessageSchema = z
  .strictObject({
    id: z.string().min(1).nullable().default(null),
    role: AiRoleSchema,
    content: z.array(AiContentSchema).min(1).readonly(),
    caller: AiCallerSchema.nullable().default(null),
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

/** A message of one text part. */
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

/** This message under `id`. Built through the schema, so the new value is validated. */
export function aiMessageWithId(message: AiMessage, id: string): AiMessage {
  return AiMessageSchema.parse({ ...message, id });
}

/** This message with every reasoning part of unknown origin marked as written by `origin`. */
export function aiMessageWithOrigin(message: AiMessage, origin: string): AiMessage {
  if (!message.content.some((part) => part.kind === "reasoning" && part.origin === null)) {
    return message;
  }
  const content = message.content.map((part) => (part.kind === "reasoning" && part.origin === null ? { ...part, origin } : part));
  return AiMessageSchema.parse({ ...message, content });
}

/** This message from or for `caller`. Built through the schema, so the new value is validated. */
export function aiMessageWithCaller(message: AiMessage, caller: AiCaller | null): AiMessage {
  return AiMessageSchema.parse({ ...message, caller });
}

/**
 * The turn notes are the leading run of text parts `<note name="...">...</note>` of a user message (folders, project, environment, git,
 * user): facts told to the model, stored with the message so the replay is byte-stable, and not something the person wrote. A part is a
 * note when it and every part before it is such a text and a later part exists; a message that is only such texts keeps its last one as
 * the person's own words.
 */
export function aiIsNotePart(message: AiMessage, index: number): boolean {
  if (message.role !== AiRole.USER || index >= message.content.length - 1) {
    return false;
  }
  return message.content.slice(0, index + 1).every((part) => part.kind === "text" && part.text.startsWith('<note name="') && part.text.endsWith("</note>"));
}

/** The text parts a skill added (their `source` has kind `skill`), in order. */
export function aiMessageSkills(message: AiMessage): readonly AiText[] {
  return message.content.filter((part): part is AiText => part.kind === "text" && part.source?.kind === TextSourceKind.Skill);
}

/** A text part for display only: the line typed for a prompt command. The model never reads it (the command's expansion stands for it). */
export function aiIsDisplayOnlyPart(part: AiContent): boolean {
  return part.kind === "text" && isDisplayOnlyTextSource(part.source?.kind);
}

/**
 * The message as the model reads it: without its display-only parts. The same object when it has none. Every path that turns a stored
 * message into model input goes through this (or skips such a part itself, `aiIsDisplayOnlyPart`).
 */
export function aiMessageForModel(message: AiMessage): AiMessage {
  if (!message.content.some(aiIsDisplayOnlyPart)) {
    return message;
  }
  return AiMessageSchema.parse({ ...message, content: message.content.filter((part) => !aiIsDisplayOnlyPart(part)) });
}

/**
 * What a person reads of this message, as typed: every text part, joined, without a turn note, a skill body or a command's expansion. A prompt
 * command shows as the line typed for it.
 */
export function aiMessageText(message: AiMessage): string {
  return message.content
    .filter((part, index): part is AiText => part.kind === "text" && (part.source === undefined || part.source.kind === TextSourceKind.CommandLine) && !aiIsNotePart(message, index))
    .map((part) => part.text)
    .join("\n");
}

/**
 * What the model reads of the text, without a turn note or a skill body: the typed text, or a prompt command's expansion in its place (never the
 * line typed for it). What an operation that reads a message (a title, a recall, a summary, a classification) is given; for a message that holds no
 * command it is `aiMessageText`.
 */
export function aiMessageModelText(message: AiMessage): string {
  return message.content
    .filter((part, index): part is AiText => part.kind === "text" && (part.source === undefined || part.source.kind === TextSourceKind.Command) && !aiIsNotePart(message, index))
    .map((part) => part.text)
    .join("\n");
}

/** What the model reads of the text: `aiMessageModelText`, then each skill body as the host added it (the text a skill used to be appended to). */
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

/** This message's parts of one extension type, in order. */
export function aiMessageExtensions<T extends AiExtension>(
  message: AiMessage,
  definition: { readonly is: (part: AiContent) => part is T },
): readonly T[] {
  return message.content.filter(definition.is);
}
