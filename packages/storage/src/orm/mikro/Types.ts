
import { Type } from "@mikro-orm/core";
import type { z } from "zod";

import { decodeJson, encodeJson } from "../../Json";
import { decodeVector, encodeVector, type VectorBytes } from "./VectorCodec";

export class EpochMs extends Type<Date, number> {
  override convertToDatabaseValue(value: Date | null): number {
    return (value === null ? null : value.getTime()) as number;
  }

  override convertToJSValue(value: number | string | null): Date {
    return (value === null || value === undefined ? null : new Date(Number(value))) as Date;
  }

  override getColumnType(): string {
    return "bigint";
  }
}

export class JsonText extends Type<unknown, string> {
  override convertToDatabaseValue(value: unknown): string {
    return (value === null || value === undefined ? null : encodeJson(value)) as string;
  }

  override convertToJSValue(value: string): unknown {
    return value === null || value === undefined ? null : decodeJson(value);
  }

  override getColumnType(): string {
    return "text";
  }

  override compareAsType(): string {
    return "string";
  }
}

// Budget of the parse cache of one column, in characters of stored text.
const PARSE_CACHE_CHARS = 16_000_000;

export function validatedJson(
  schema: z.ZodType,
  options: { readonly sparse?: boolean; readonly cached?: boolean; readonly upgrade?: (raw: unknown) => unknown } = {},
): new () => Type<unknown, string> {
  // With `cached`, a stored text that parsed once returns the same parsed (read-only) value on the next read: the
  // model steps of a turn read the same rows again and again. A text that fails the schema is never stored here.
  const cache = new Map<string, unknown>();
  let cachedChars = 0;
  const remember = (value: string, parsed: unknown): void => {
    if (value.length > PARSE_CACHE_CHARS / 8) {
      return;
    }
    cache.set(value, parsed);
    cachedChars += value.length;
    for (const key of cache.keys()) {
      if (cachedChars <= PARSE_CACHE_CHARS) {
        break;
      }
      cache.delete(key);
      cachedChars -= key.length;
    }
  };
  return class ValidatedJson extends JsonText {
    override convertToJSValue(value: string): unknown {
      if (value === null || value === undefined) {
        return null;
      }
      if (options.cached === true && cache.has(value)) {
        return cache.get(value);
      }
      const decoded = decodeJson(value);
      const raw = options.upgrade === undefined ? decoded : options.upgrade(decoded);
      const parsed = schema.parse(raw);
      const result = options.sparse === true ? raw : parsed;
      if (options.cached === true) {
        remember(value, result);
      }
      return result;
    }
  };
}

export class VectorBlob extends Type<readonly number[], Uint8Array> {
  override convertToDatabaseValue(value: readonly number[] | null): Uint8Array {
    return (value === null || value === undefined ? null : Buffer.from(encodeVector(value))) as never;
  }

  override convertToJSValue(value: VectorBytes): readonly number[] {
    return (value === null || value === undefined ? null : decodeVector(value)) as never;
  }

  override getColumnType(_prop: unknown, platform: { getBlobDeclarationSQL(): string }): string {
    return platform.getBlobDeclarationSQL();
  }

  override compareAsType(): string {
    return "Buffer";
  }
}

export class TagsJson extends Type<readonly string[], string> {
  override convertToDatabaseValue(value: readonly string[] | null): string {
    return JSON.stringify((value ?? []).map((item) => String(item)));
  }

  override convertToJSValue(value: string): readonly string[] {
    try {
      const parsed: unknown = JSON.parse(value);
      return Array.isArray(parsed) ? parsed.map((item) => String(item)) : [];
    } catch {
      return [];
    }
  }

  override getColumnType(): string {
    return "text";
  }

  override compareAsType(): string {
    return "string";
  }
}
