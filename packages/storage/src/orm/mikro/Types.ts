/**
 * The column kinds of the mikro adapter, the same on every database. Time is epoch milliseconds in a 64-bit integer, JSON is text,
 * a flag is a boolean, an enum is its plain text.
 *
 * MikroORM spells a column kind as a `Type` subclass (`convertToDatabaseValue` / `convertToJSValue`). The JSON codec is
 * `Json.ts`'s own (`encodeJson` keeps a `Date` and a `Uint8Array` that plain JSON would lose).
 */

import { Type } from "@mikro-orm/core";
import type { z } from "zod";

import { decodeJson, encodeJson } from "../../Json";
import { decodeVector, encodeVector, type VectorBytes } from "./VectorCodec";

/**
 * `Date` <-> epoch milliseconds in a `bigint` column (an epoch in milliseconds does not fit PostgreSQL's 32-bit `integer`; SQLite
 * stores both as its one integer). `pg` returns a `bigint` as a string, so reading goes through `Number`. Every conversion here
 * tolerates null: MikroORM calls a custom type with the null of a nullable column, and a null must stay a SQL NULL.
 */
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

/** Free-form JSON: a text column holding `encodeJson`'s form. */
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

  /** The column is compared and updated as the text it is, never as a JSON value. */
  override compareAsType(): string {
    return "string";
  }
}

/**
 * A JSON column that holds a typed value: read back validated; `sparse` returns the document as stored, not the parsed copy.
 * `upgrade` reads a document written under an earlier shape as the current one before it is validated (a read only: the row
 * stays as it was until it is next written).
 */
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

/**
 * A vector of floats (an embedding) as Float32 bytes in a blob column (`blob`; `bytea` on PostgreSQL), through `VectorCodec.ts`:
 * about 5 times smaller than JSON text, and read back at Float32 precision.
 */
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

/** A fact's tags, a list of strings, as a JSON list in a text column; read back as an array, never null (`tagsJson`). */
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
