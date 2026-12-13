import { readFileSync, writeFileSync } from "node:fs";

import { UsageError } from "./Args";
import { flag } from "./Command";
import type { Io } from "./Io";

// Body flags are --in / --from / --out, never --file: --files is a global flag.
/** `--in <file|->`: where a body is read from (`-` is standard input). */
export const IN_FLAG = flag("in", "string", "Read the input from a file, or - for standard input", { value: "<file|->" });
/** `--out <file>`: where a result is written instead of standard output. */
export const OUT_FLAG = flag("out", "string", "Write the result to a file instead of standard output", { value: "<file>" });

function readFile(path: string): Buffer {
  try {
    return readFileSync(path);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    const why = code === "ENOENT" ? "no such file" : code === "EISDIR" ? "it is a folder" : (error as Error).message;
    throw new UsageError(`cannot read ${path}: ${why}`);
  }
}

/** The text of `source`: `-` is standard input (a terminal is a `UsageError`), anything else a file on disk. */
export async function readInput(io: Pick<Io, "readAll">, source: string): Promise<string> {
  if (source === "-") {
    const text = await io.readAll();
    if (text === null) {
      throw new UsageError("nothing on standard input: pipe the input in, or pass a file");
    }
    return text;
  }
  return readFile(source).toString("utf8");
}

/** Like `readInput` for bytes (an upload); standard input is read as text. */
export async function readInputBytes(io: Pick<Io, "readAll">, source: string): Promise<Uint8Array> {
  return source === "-" ? new TextEncoder().encode(await readInput(io, source)) : new Uint8Array(readFile(source));
}

/** The JSON in `source`; a parse failure names the source. */
export async function readJsonInput(io: Pick<Io, "readAll">, source: string): Promise<unknown> {
  const text = await readInput(io, source);
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new UsageError(`${source === "-" ? "standard input" : source} is not valid JSON: ${(error as Error).message}`);
  }
}

/** Writes `data` to the file `out`, or to standard output; binary data is never sent to a terminal. Returns the file written, or null. */
export function writeOutput(io: Io, out: string | undefined, data: string | Uint8Array): string | null {
  if (out !== undefined) {
    try {
      writeFileSync(out, data);
    } catch (error) {
      throw new UsageError(`cannot write ${out}: ${(error as Error).message}`);
    }
    return out;
  }
  if (typeof data === "string") {
    io.stdout(data);
  } else if (io.stdoutIsTty === true) {
    throw new UsageError("refusing to write binary data to the terminal: pass --out <file> or redirect standard output");
  } else if (io.stdoutBytes !== undefined) {
    io.stdoutBytes(data);
  } else {
    io.stdout(new TextDecoder().decode(data));
  }
  return null;
}
