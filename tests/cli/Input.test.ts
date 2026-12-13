import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { UsageError, readInput, readJsonInput, writeOutput } from "@agent-harness/cli";
import type { Io } from "@agent-harness/cli";

const dir = mkdtempSync(join(tmpdir(), "agha-input-"));
const piped = (text: string | null) => ({ readAll: async () => text });

function fakeIo(extra: Partial<Io> = {}): { io: Io; out: () => string; bytes: () => Uint8Array[] } {
  let out = "";
  const bytes: Uint8Array[] = [];
  const io: Io = { stdout: (t) => void (out += t), stderr: () => undefined, readLine: async () => null, readAll: async () => null, env: {}, platform: "linux", interactive: false, stdoutBytes: (d) => void bytes.push(d), ...extra };
  return { io, out: () => out, bytes: () => bytes };
}

describe("reading input", () => {
  test("- reads standard input, a path reads the file", async () => {
    const path = join(dir, "a.txt");
    writeFileSync(path, "from file");
    expect(await readInput(piped("from stdin"), "-")).toBe("from stdin");
    expect(await readInput(piped(null), path)).toBe("from file");
  });

  test.each([
    ["a terminal on standard input", piped(null), "-", "nothing on standard input"],
    ["a missing file", piped(null), join(dir, "missing.txt"), "no such file"],
    ["a folder", piped(null), dir, dir],
  ])("%s is a usage error", async (_name, io, source, text) => {
    const error = await readInput(io, source).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(UsageError);
    expect((error as Error).message).toContain(text);
  });

  test("JSON is parsed and a bad document names its source", async () => {
    const path = join(dir, "b.json");
    writeFileSync(path, "{ nope");
    expect(await readJsonInput(piped('{"a":1}'), "-")).toEqual({ a: 1 });
    const error = await readJsonInput(piped(null), path).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(UsageError);
    expect((error as Error).message).toContain(`${path} is not valid JSON`);
  });
});

describe("writing output", () => {
  test("--out writes the file, else standard output", () => {
    const path = join(dir, "out.bin");
    const { io, out } = fakeIo();
    expect(writeOutput(io, path, new Uint8Array([1, 2, 3]))).toBe(path);
    expect([...readFileSync(path)]).toEqual([1, 2, 3]);
    expect(writeOutput(io, undefined, "text")).toBeNull();
    expect(out()).toBe("text");
  });

  test("binary data goes to a pipe but never to a terminal", () => {
    const pipe = fakeIo();
    writeOutput(pipe.io, undefined, new Uint8Array([9]));
    expect(pipe.bytes()).toEqual([new Uint8Array([9])]);
    const tty = fakeIo({ stdoutIsTty: true });
    expect(() => writeOutput(tty.io, undefined, new Uint8Array([9]))).toThrow("pass --out <file>");
    expect(() => writeOutput(tty.io, undefined, "text is fine")).not.toThrow();
  });
});
