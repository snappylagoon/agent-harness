/**
 * The one codec of a stored vector: a Float32 array as little-endian bytes (4 bytes a value, no header), the same on every machine
 * and every database (libSQL and SQLite `blob`, PostgreSQL `bytea`). A value is kept at Float32 precision (`Math.fround`), NaN
 * and the infinities included; a size is `bytes / 4`, so a stored vector is always a whole number of values.
 */

const WIDTH = 4;

/** The vector's bytes, little-endian. */
export function encodeVector(vector: readonly number[]): Uint8Array {
  const bytes = new Uint8Array(vector.length * WIDTH);
  const view = new DataView(bytes.buffer);
  vector.forEach((value, index) => view.setFloat32(index * WIDTH, Number(value), true));
  return bytes;
}

/** What a driver hands back for a blob: a `Buffer`, a `Uint8Array` or an `ArrayBuffer`. */
export type VectorBytes = Uint8Array | ArrayBuffer;

/** The vector held in these bytes; a length that is not a whole number of values is an error (a damaged row is never read as another size). */
export function decodeVector(stored: VectorBytes): number[] {
  const bytes = stored instanceof Uint8Array ? stored : new Uint8Array(stored);
  if (bytes.byteLength % WIDTH !== 0) {
    throw new RangeError(`a stored vector is a whole number of Float32 values; got ${bytes.byteLength} bytes`);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const vector: number[] = new Array(bytes.byteLength / WIDTH);
  for (let index = 0; index < vector.length; index += 1) {
    vector[index] = view.getFloat32(index * WIDTH, true);
  }
  return vector;
}
