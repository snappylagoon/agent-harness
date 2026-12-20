
const WIDTH = 4;

export function encodeVector(vector: readonly number[]): Uint8Array {
  const bytes = new Uint8Array(vector.length * WIDTH);
  const view = new DataView(bytes.buffer);
  vector.forEach((value, index) => view.setFloat32(index * WIDTH, Number(value), true));
  return bytes;
}

export type VectorBytes = Uint8Array | ArrayBuffer;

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
