import { AiFileMedium } from "../../Media";

export type Wire = Record<string, unknown>;

export const BEDROCK_CONVERTER_ID = "bedrock_converse";

export const FORMATS: Readonly<Record<string, ReadonlySet<string>>> = {
  [AiFileMedium.Image]: new Set(["png", "jpeg", "gif", "webp"]),
  [AiFileMedium.Video]: new Set(["mkv", "mov", "mp4", "webm", "flv", "mpeg", "mpg", "wmv", "three_gp"]),
  [AiFileMedium.File]: new Set(["pdf", "csv", "doc", "docx", "xls", "xlsx", "html", "txt", "md"]),
  [AiFileMedium.Text]: new Set(["csv", "html", "txt", "md"]),
};

export const SCHEMA_BOUND_LIMIT = 1_000_000;
const UPPER_BOUNDS: ReadonlySet<string> = new Set(["maxLength", "maxItems", "maxProperties"]);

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

export function wireToolId(id: string): string {
  return id.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64);
}

export function base64Bytes(data: string): Uint8Array {
  return new Uint8Array(Buffer.from(data, "base64"));
}

export function base64Text(data: Uint8Array): string {
  return Buffer.from(data).toString("base64");
}
