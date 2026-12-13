// What the Converse request and answer maps share: the block formats, the tool id and schema rules, base64 bytes. Pure.
import { AiFileMedium } from "../../Media";

/** A Converse wire object: the SDK's request and event shapes are structural, so this stays loose at the boundary. */
export type Wire = Record<string, unknown>;

/** The converter's id, and the `source` of the deltas it cannot read. */
export const BEDROCK_CONVERTER_ID = "bedrock_converse";

/**
 * The formats each Converse block takes: the SDK's `ImageFormat`, `VideoFormat` and `DocumentFormat` enums, which a test
 * holds this table to. A `text` file in another format (xml, css, rtf ...) is sent as a text block instead, since its
 * content is text either way.
 */
export const FORMATS: Readonly<Record<string, ReadonlySet<string>>> = {
  [AiFileMedium.Image]: new Set(["png", "jpeg", "gif", "webp"]),
  [AiFileMedium.Video]: new Set(["mkv", "mov", "mp4", "webm", "flv", "mpeg", "mpg", "wmv", "three_gp"]),
  [AiFileMedium.File]: new Set(["pdf", "csv", "doc", "docx", "xls", "xlsx", "html", "txt", "md"]),
  [AiFileMedium.Text]: new Set(["csv", "html", "txt", "md"]),
};

/** The largest upper bound Bedrock accepts in a tool's schema (a model behind it answers `'maxLength' must not exceed 1000000` to the whole request otherwise). */
export const SCHEMA_BOUND_LIMIT = 1_000_000;
const UPPER_BOUNDS: ReadonlySet<string> = new Set(["maxLength", "maxItems", "maxProperties"]);

/**
 * A tool's input schema as Bedrock takes it: an upper bound over `SCHEMA_BOUND_LIMIT` (`maxLength`, `maxItems`, `maxProperties`) is left out, because one tool of an
 * MCP server that writes such a bound would otherwise fail every request that lists it. The server still checks its own input, so nothing is loosened.
 */
export function boundedSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) {
    return schema.map(boundedSchema);
  }
  if (schema === null || typeof schema !== "object") {
    return schema;
  }
  return Object.fromEntries(
    Object.entries(schema as Record<string, unknown>)
      .filter(([key, value]) => !(UPPER_BOUNDS.has(key) && typeof value === "number" && value > SCHEMA_BOUND_LIMIT))
      .map(([key, value]) => [key, boundedSchema(value)]),
  );
}

/**
 * A tool call id as Converse takes it: letters, digits, `_` and `-`, at most 64. A history that crossed models carries ids of
 * other providers' shapes (OpenAI's Responses ids are hundreds of characters with `|`), and Claude refuses them. The call and its
 * result map the same way, so they still pair. (The rule is Pi's `normalizeToolCallId`, pi-mono, MIT.)
 */
export function wireToolId(id: string): string {
  return id.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64);
}

export function base64Bytes(data: string): Uint8Array {
  return new Uint8Array(Buffer.from(data, "base64"));
}

export function base64Text(data: Uint8Array): string {
  return Buffer.from(data).toString("base64");
}
