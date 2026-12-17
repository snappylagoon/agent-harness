/**
 * `bun run test:unit`: the unit tests of core, agent and sessions in parallel `bun test` processes: one for the slow files, and the rest split in shards.
 * The self-edit binding tests prepare a real workspace per case (15 to 50 s each, 20+ cases); run in line with the
 * other 3,900 tests they alone push the step past 25 minutes. Each lane prints its own bun output; the last lines
 * are one combined summary so a reader of the log (the golden runner) sees one total.
 */
const SLOW = ["tests/sessions/SelfEditBindings.test.ts", "tests/sessions/SelfEditRuns.test.ts"];
const SHARDS = 3;
/** The default 5 s per test is too short for git clones and process spawns when the lanes share the machine. */
const TEST_TIMEOUT_MS = 30000;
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
  const proc = Bun.spawn(["bun", "test", "--timeout", String(TEST_TIMEOUT_MS), ...args], { stdout: "pipe", stderr: "pipe", env: { ...process.env } });
  let text = "";
  const pump = async (stream: ReadableStream<Uint8Array>, sink: { write(chunk: string): unknown }) => {
    const decoder = new TextDecoder();
    for await (const chunk of stream) { const part = decoder.decode(chunk, { stream: true }); text += part; sink.write(part); }
  };
  await Promise.all([pump(proc.stdout, process.stdout), pump(proc.stderr, process.stderr)]);
  return { code: await proc.exited, text };
}

if (import.meta.main) {
  const ignoreSlow = SLOW.flatMap(file => ["--path-ignore-patterns", file]);
  const results = await Promise.all([
    lane(SLOW),
    ...Array.from({ length: SHARDS }, (_, index) => lane([...ROOTS, ...ignoreSlow, `--shard=${index + 1}/${SHARDS}`])),
  ]);
  const total = sumCounts(results.map(r => r.text));
  console.log(`\n combined unit total:\n ${total.pass} pass\n ${total.skip} skip\n ${total.fail} fail`);
  process.exit(results.every(r => r.code === 0) ? 0 : 1);
}
