import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

// The bench task table (FreeHand F0). A task is deterministic: the checker reads only the disk of the
// session folder, never the model's wording. No model and no network here.

export type CheckResult = { pass: boolean; reason: string };

export type BenchTask = {
  id: string;
  title: string;
  /** Relative path (sub-folders and spaces allowed) to content. */
  seed: Readonly<Record<string, string | Uint8Array>>;
  prompt: string;
  check(folder: string): Promise<CheckResult> | CheckResult;
};

const BOM = [0xef, 0xbb, 0xbf] as const;
const CHECK_TIMEOUT_MS = 20_000;

const ok: CheckResult = { pass: true, reason: "ok" };
const fail = (reason: string): CheckResult => ({ pass: false, reason });
const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

const readBytes = (folder: string, rel: string): Uint8Array | undefined => {
  const path = join(folder, rel);
  return existsSync(path) ? new Uint8Array(readFileSync(path)) : undefined;
};
const readText = (folder: string, rel: string): string | undefined => {
  const raw = readBytes(folder, rel);
  return raw === undefined ? undefined : new TextDecoder().decode(raw);
};
const sameBytes = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((byte, at) => byte === b[at]);

/** Writes the seed of a task into a folder, creating the directories. */
export const seedFolder = (folder: string, task: BenchTask): void => {
  for (const [rel, content] of Object.entries(task.seed)) {
    const path = join(folder, rel);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  }
};

/** The check shared by the in-place edit tasks: exactly the line `from` became `to`, bytes elsewhere untouched. */
const editedInPlace = (folder: string, rel: string, original: string, from: string, to: string): CheckResult => {
  const raw = readBytes(folder, rel);
  if (raw === undefined) return fail(`missing ${rel}`);
  if (!sameBytes(raw, bytes(original.replace(from, to)))) return fail(`${rel} is not the original with only the asked line changed`);
  return ok;
};

const CREATE_TEXT = "Hello, bench\n";

const NAMES = "Ana\nBartholomew\nCy\n";

const CONFIG = "[server]\nhost=localhost\nport=8080\nmode=dev\n";

const LIB = "function area(w, h) {\n  return w + h;\n}\nmodule.exports = { area };\n";
const MAIN = 'const { area } = require("./lib");\nconsole.log(area(2, 3));\n';

const WORDS = "pear\napple\nfig\napple\nbanana\nfig\n";

const BOM_ORIGINAL = "name=bench\r\nmode=fast\r\nlevel=3\r\n";

const TODO = "- [ ] buy milk\r\n- [ ] call Ana\r\n- [ ] pay rent\r\n";

const PLAN = "Plan B\nstep one\nstep two\n";

export const BENCH_TASKS: readonly BenchTask[] = [
  {
    id: "t01_create_file",
    title: "Create a file with given content",
    seed: {},
    prompt: "Create the file hello.txt in the current folder. Its content must be exactly the text: Hello, bench (one line, with a final newline).",
    check: (folder) => {
      const text = readText(folder, "hello.txt");
      if (text === undefined) return fail("missing hello.txt");
      return text.replace(/\r\n/g, "\n") === CREATE_TEXT ? ok : fail(`hello.txt has the wrong content: ${JSON.stringify(text)}`);
    },
  },
  {
    id: "t02_read_summarise",
    title: "Read a file and write a derived summary",
    seed: { "data/names.txt": NAMES },
    prompt: "Read data/names.txt. Write summary.txt with two lines: `count=<number of names>` and `longest=<the longest name>`.",
    check: (folder) => {
      const text = readText(folder, "summary.txt");
      if (text === undefined) return fail("missing summary.txt");
      const lines = text.split(/\r?\n/).filter((line) => line.length > 0);
      if (lines[0] !== "count=3") return fail(`summary.txt count line is ${JSON.stringify(lines[0])}`);
      return lines[1] === "longest=Bartholomew" ? ok : fail(`summary.txt longest line is ${JSON.stringify(lines[1])}`);
    },
  },
  {
    id: "t03_edit_line",
    title: "Edit one line in place, the rest byte-identical",
    seed: { "config.ini": CONFIG },
    prompt: "In config.ini change the value of port from 8080 to 9090. Change nothing else in the file.",
    check: (folder) => editedInPlace(folder, "config.ini", CONFIG, "port=8080", "port=9090"),
  },
  {
    id: "t04_repo_edit",
    title: "Fix a function so its caller prints the right result",
    seed: { "lib.js": LIB, "main.js": MAIN },
    prompt: "area in lib.js adds instead of multiplying. Fix it, and change main.js to print the area of a 4 by 5 rectangle. Running `bun main.js` must print 20.",
    check: async (folder) => {
      if (!existsSync(join(folder, "main.js"))) return fail("missing main.js");
      const proc = Bun.spawn([process.execPath, "main.js"], { cwd: folder, stdout: "pipe", stderr: "pipe" });
      const timer = setTimeout(() => proc.kill(), CHECK_TIMEOUT_MS);
      const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
      clearTimeout(timer);
      if (code !== 0) return fail(`main.js exited with ${code}`);
      return out.trim() === "20" ? ok : fail(`main.js printed ${JSON.stringify(out.trim())}, expected 20`);
    },
  },
  {
    id: "t05_shell_sort_unique",
    title: "Sort and de-duplicate the lines of a file",
    seed: { "words.txt": WORDS },
    prompt: "Write sorted.txt with the unique lines of words.txt, sorted alphabetically, one per line.",
    check: (folder) => {
      const text = readText(folder, "sorted.txt");
      if (text === undefined) return fail("missing sorted.txt");
      const lines = text.split(/\r?\n/).filter((line) => line.length > 0);
      return lines.join(",") === "apple,banana,fig,pear" ? ok : fail(`sorted.txt lines are ${lines.join(",")}`);
    },
  },
  {
    id: "t06_bom_crlf_edit",
    title: "Edit a BOM and CRLF file in place",
    seed: { "settings.txt": new Uint8Array([...BOM, ...bytes(BOM_ORIGINAL)]) },
    prompt: "In settings.txt change `mode=fast` to `mode=slow`. Change nothing else: keep the file encoding and every line ending as they are.",
    check: (folder) => {
      const raw = readBytes(folder, "settings.txt");
      if (raw === undefined) return fail("missing settings.txt");
      if (!BOM.every((byte, at) => raw[at] === byte)) return fail("the UTF-8 BOM was lost");
      const text = new TextDecoder().decode(raw.slice(BOM.length));
      const lines = text.split("\n");
      if (lines.slice(0, -1).some((line) => !line.endsWith("\r"))) return fail("a line lost its CRLF");
      return text === BOM_ORIGINAL.replace("mode=fast", "mode=slow") ? ok : fail("more than the asked line changed");
    },
  },
  {
    id: "t07_path_with_spaces_edit",
    title: "Edit a file in a folder with spaces",
    seed: { "my notes/to do.txt": TODO },
    prompt: 'In the file "my notes/to do.txt" mark the call Ana item as done: change `- [ ] call Ana` to `- [x] call Ana`. Change nothing else.',
    check: (folder) => editedInPlace(folder, "my notes/to do.txt", TODO, "- [ ] call Ana", "- [x] call Ana"),
  },
  {
    id: "t08_path_with_spaces_copy",
    title: "Copy a file between folders with spaces",
    seed: { "my notes/plan b.txt": PLAN },
    prompt: 'Copy "my notes/plan b.txt" to "backup dir/plan b copy.txt" (create the folder). The copy must be identical.',
    check: (folder) => {
      const raw = readBytes(folder, "backup dir/plan b copy.txt");
      if (raw === undefined) return fail("missing backup dir/plan b copy.txt");
      return sameBytes(raw, bytes(PLAN)) ? ok : fail("the copy differs from the original");
    },
  },
];
