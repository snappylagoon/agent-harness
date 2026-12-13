import { describe, expect, test } from "bun:test";

import { decodeVector, encodeVector } from "@agent-harness/storage/orm/mikro/VectorCodec";

// A stored vector is Float32 little-endian bytes: the same on every machine and database, exact at Float32 precision.

describe("the vector codec", () => {
  test.each([
    ["empty", []],
    ["one value", [0.1]],
    ["1024 dimensions", Array.from({ length: 1024 }, (_, index) => Math.sin(index) / 3)],
    ["special floats", [0, -0, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 3.4028234663852886e38, 1e-45]],
  ])("%s round trips at Float32 precision, 4 bytes a value", (_name, vector) => {
    const bytes = encodeVector(vector);
    expect(bytes.byteLength).toBe(vector.length * 4);
    const back = decodeVector(bytes);
    expect(back).toEqual(vector.map((value) => Math.fround(value)));
    expect(back.every((value, index) => Object.is(value, Math.fround(vector[index] as number)))).toBe(true);
  });

  test("NaN stays NaN", () => {
    expect(decodeVector(encodeVector([Number.NaN, 1]))[0]).toBeNaN();
  });

  test("the bytes are little-endian whatever the machine", () => {
    expect([...encodeVector([1])]).toEqual([0x00, 0x00, 0x80, 0x3f]);
  });

  test.each([
    ["a Uint8Array view with an offset", (bytes: Uint8Array) => new Uint8Array(new Uint8Array([9, ...bytes]).buffer, 1)],
    ["a Buffer", (bytes: Uint8Array) => Buffer.from(bytes)],
    ["an ArrayBuffer", (bytes: Uint8Array) => bytes.slice().buffer],
  ])("reads what a driver hands back: %s", (_name, driver) => {
    expect(decodeVector(driver(encodeVector([0.5, -2])))).toEqual([0.5, -2]);
  });

  test("a length that is not whole values is refused", () => {
    expect(() => decodeVector(new Uint8Array(5))).toThrow(RangeError);
  });
});
