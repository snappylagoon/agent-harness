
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

export function validatedJson(
  schema: z.ZodType,
  options: { readonly sparse?: boolean; readonly upgrade?: (raw: unknown) => unknown } = {},
): new () => Type<unknown, string> {
  return class ValidatedJson extends JsonText {
    override convertToJSValue(value: string): unknown {
      if (value === null || value === undefined) {
        return null;
      }
      const decoded = decodeJson(value);
      const raw = options.upgrade === undefined ? decoded : options.upgrade(decoded);
      const parsed = schema.parse(raw);
      return options.sparse === true ? raw : parsed;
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
