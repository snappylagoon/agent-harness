import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { BENCH_TASKS, seedFolder } from "./Tasks";

// OFFLINE: each checker passes on the right disk state and fails on a wrong one. No model, no network.

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

type State = Readonly<Record<string, string | Uint8Array>>;
const taskOf = (id: string) => BENCH_TASKS.find((task) => task.id === id)!;
const enc = (text: string): Uint8Array => new TextEncoder().encode(text);
const BOM = [0xef, 0xbb, 0xbf];
const withBom = (text: string): Uint8Array => new Uint8Array([...BOM, ...enc(text)]);

/** Seeds the task, then overlays the given files (a value replaces the seeded file). */
const run = async (id: string, files: State) => {
  const folder = mkdtempSync(join(tmpdir(), "bench-tasks-"));
  dirs.push(folder);
  const task = taskOf(id);
  seedFolder(folder, task);
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, rel)), { recursive: true });
    writeFileSync(join(folder, rel), content);
  }
  return task.check(folder);
};

const GOOD_MAIN = 'const { area } = require("./lib");\nconsole.log(area(4, 5));\n';
const GOOD_LIB = "function area(w, h) {\n  return w * h;\n}\nmodule.exports = { area };\n";
const TODO_BAD = "- [ ] buy milk\r\n- [ ] call Ana\r\n- [ ] pay rent\r\nextra\r\n";

const TABLE: [string, State, State, string][] = [
  ["t01_create_file", { "hello.txt": "Hello, bench\n" }, { "hello.txt": "Hello\n" }, "wrong content"],
  ["t02_read_summarise", { "summary.txt": "count=3\nlongest=Bartholomew\n" }, { "summary.txt": "count=2\nlongest=Ana\n" }, "count line"],
  [
    "t03_edit_line",
    { "config.ini": "[server]\nhost=localhost\nport=9090\nmode=dev\n" },
    { "config.ini": "[server]\nhost=localhost\nport=9090\nmode=prod\n" },
    "only the asked line",
  ],
  ["t04_repo_edit", { "lib.js": GOOD_LIB, "main.js": GOOD_MAIN }, { "lib.js": GOOD_LIB }, "expected 20"],
  ["t05_shell_sort_unique", { "sorted.txt": "apple\nbanana\nfig\npear\n" }, { "sorted.txt": "apple\napple\nbanana\nfig\nfig\npear\n" }, "sorted.txt lines"],
  [
    "t06_bom_crlf_edit",
    { "settings.txt": withBom("name=bench\r\nmode=slow\r\nlevel=3\r\n") },
    { "settings.txt": withBom("name=bench\r\nmode=fast\r\nlevel=3\r\n") },
    "more than the asked line",
  ],
  [
    "t07_path_with_spaces_edit",
    { "my notes/to do.txt": "- [ ] buy milk\r\n- [x] call Ana\r\n- [ ] pay rent\r\n" },
    { "my notes/to do.txt": TODO_BAD },
    "only the asked line",
  ],
  ["t08_path_with_spaces_copy", { "backup dir/plan b copy.txt": "Plan B\nstep one\nstep two\n" }, { "backup dir/plan b copy.txt": "Plan B\n" }, "differs"],
];

describe("bench tasks", () => {
  test("ids are unique and there are 8 tasks", () => {
    expect(BENCH_TASKS.length).toBe(8);
    expect(new Set(BENCH_TASKS.map((task) => task.id)).size).toBe(8);
  });

  test("the seed writer creates directories and keeps bytes", async () => {
    const folder = mkdtempSync(join(tmpdir(), "bench-tasks-"));
    dirs.push(folder);
    seedFolder(folder, taskOf("t06_bom_crlf_edit"));
    expect([...readFileSync(join(folder, "settings.txt")).subarray(0, 3)]).toEqual(BOM);
    seedFolder(folder, taskOf("t07_path_with_spaces_edit"));
    expect(readFileSync(join(folder, "my notes", "to do.txt"), "utf8")).toContain("call Ana");
  });

  test.each(TABLE)("%s: passes on the right output, fails on the wrong one", async (id, good, bad, reason) => {
    expect((await run(id, good)).pass).toBe(true);
    const failed = await run(id, bad);
    expect(failed.pass).toBe(false);
    expect(failed.reason).toContain(reason);
  });

  test("an untouched seed never passes", async () => {
    for (const task of BENCH_TASKS) {
      const folder = mkdtempSync(join(tmpdir(), "bench-tasks-"));
      dirs.push(folder);
      seedFolder(folder, task);
      expect((await task.check(folder)).pass).toBe(false);
    }
  });

  test.each([
    ["BOM stripped", enc("name=bench\r\nmode=slow\r\nlevel=3\r\n"), "BOM"],
    ["a line lost its CRLF", withBom("name=bench\nmode=slow\r\nlevel=3\r\n"), "CRLF"],
  ])("the BOM task fails when %s", async (_name, content, reason) => {
    const result = await run("t06_bom_crlf_edit", { "settings.txt": content });
    expect(result.pass).toBe(false);
    expect(result.reason).toContain(reason);
  });
});
