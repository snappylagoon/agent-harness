/**
 * `bun run test:unit`: the unit tests of core, agent and sessions in two parallel `bun test` processes.
 * The self-edit binding tests prepare a real workspace per case (15 to 50 s each, 20+ cases); run in line with the
 * other 3,900 tests they alone push the step past 25 minutes. Each lane prints its own bun output; the last lines
 * are one combined summary so a reader of the log (the golden runner) sees one total.
 */
const SLOW = ["tests/sessions/SelfEditBindings.test.ts", "tests/sessions/SelfEditRuns.test.ts"];
const ROOTS = ["tests/core", "tests/agent", "tests/sessions"];

export function sumCounts(outputs: readonly string[]): { pass: number; fail: number; skip: number } {
  const total = { pass: 0, fail: 0, skip: 0 };
  for (const text of outputs) for (const word of ["pass", "fail", "skip"] as const) {
    let last = 0;
    for (const m of text.matchAll(new RegExp(String.raw`^\s*(\d+)\s+${word}\b`, "gm"))) last = parseInt(m[1] as string, 10);
    total[word] += last;
  }
  return total;
}

async function lane(args: string[]): Promise<{ code: number; text: string }> {
  const proc = Bun.spawn(["bun", "test", ...args], { stdout: "pipe", stderr: "pipe", env: { ...process.env } });
  let text = "";
  const pump = async (stream: ReadableStream<Uint8Array>, sink: typeof process.stdout) => {
    const decoder = new TextDecoder();
    for await (const chunk of stream) { const part = decoder.decode(chunk, { stream: true }); text += part; sink.write(part); }
  };
  await Promise.all([pump(proc.stdout, process.stdout), pump(proc.stderr, process.stderr)]);
  return { code: await proc.exited, text };
}

if (import.meta.main) {
  const results = await Promise.all([
    lane([...ROOTS, "--path-ignore-patterns", "tests/sessions/SelfEditBindings.test.ts", "--path-ignore-patterns", "tests/sessions/SelfEditRuns.test.ts"]),
    lane(SLOW),
  ]);
  const total = sumCounts(results.map(r => r.text));
  console.log(`\n combined unit total:\n ${total.pass} pass\n ${total.skip} skip\n ${total.fail} fail`);
  process.exit(results.every(r => r.code === 0) ? 0 : 1);
}
