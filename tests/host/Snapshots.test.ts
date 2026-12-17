import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join, parse } from "node:path";

import { runGit } from "@agent-harness/plugin-projects";
import type { GitRunner } from "@agent-harness/plugin-projects";
import { SnapshotOff, createTurnSnapshots } from "@agent-harness/host/Snapshots";
import type { TurnSnapshotsOptions } from "@agent-harness/host/Snapshots";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function world(extra: Partial<TurnSnapshotsOptions> = {}) {
  const base = mkdtempSync(join(tmpdir(), "snap-"));
  dirs.push(base);
  const folder = join(base, "work");
  mkdirSync(folder);
  const snapshotsDir = join(base, "store");
  const snaps = createTurnSnapshots({ snapshotsDir, ...extra });
  const hidden = join(snapshotsDir, "s1.git");
  const put = (path: string, data: string | Buffer): void => {
    mkdirSync(join(folder, path, ".."), { recursive: true });
    writeFileSync(join(folder, path), data);
  };
  const git = (...args: string[]): string => runGit(["--git-dir", hidden, ...args]);
  return { base, folder, snapshotsDir, snaps, hidden, put, git };
}

const MB = 1_048_576;

type Edit = (w: ReturnType<typeof world>) => void;
const rows: [string, Edit, string[], Edit | null][] = [
  ["add", (w) => w.put("b.txt", "b"), ["added b.txt"], null],
  ["modify", (w) => w.put("a.txt", "changed"), ["modified a.txt"], null],
  ["delete", (w) => rmSync(join(w.folder, "a.txt")), ["deleted a.txt"], null],
  ["rename", (w) => renameSync(join(w.folder, "a.txt"), join(w.folder, "z.txt")), ["renamed a.txt>z.txt"], null],
  ["case-only rename", (w) => renameSync(join(w.folder, "Case.txt"), join(w.folder, "case.txt")), ["renamed Case.txt>case.txt"], (w) => w.put("Case.txt", "same content")],
  ["1 MB kept, 1 MB + 1 left out", (w) => { w.put("big.bin", Buffer.alloc(MB)); w.put("bigger.bin", Buffer.alloc(MB + 1)); }, ["added big.bin"], null],
  ["ignored folder", (w) => w.put("node_modules/x/index.js", "x"), [], null],
  ["a .env", (w) => { w.put(".env", "KEY=1"); w.put("sub/.env.local", "KEY=2"); }, [], null],
  ["empty turn", () => undefined, [], null],
  ["nested .git", (w) => { w.put("sub/.git/config", "[core]"); w.put("sub/f.txt", "f"); }, [], null],
];

describe("changes between two turns", () => {
  test.each(rows)("%s", async (_name, edit, expected, before) => {
    const w = world();
    w.put("a.txt", "alpha");
    if (before) {
      before(w);
    }
    expect(await w.snaps.checkpoint("s1", w.folder, "t1")).toHaveProperty("commit");
    edit(w);
    expect(await w.snaps.checkpoint("s1", w.folder, "t2")).toHaveProperty("commit");
    const got = await w.snaps.changes("s1", "t1", "t2");
    const list = "changes" in got ? got.changes.map((c) => (c.from ? `${c.status} ${c.from}>${c.path}` : `${c.status} ${c.path}`)) : got;
    expect(list).toEqual(expected);
  });
});

describe("the store", () => {
  test("an empty turn still makes its own commit, and list names the turns", async () => {
    const w = world();
    w.put("a.txt", "a");
    const one = await w.snaps.checkpoint("s1", w.folder, "t1");
    const two = await w.snaps.checkpoint("s1", w.folder, "t2");
    expect(one).toHaveProperty("commit");
    expect(two).toHaveProperty("commit");
    expect((one as { commit: string }).commit).not.toBe((two as { commit: string }).commit);
    expect((await w.snaps.list("s1")).sort()).toEqual(["t1", "t2"]);
    await w.snaps.remove("s1");
    expect(existsSync(w.hidden)).toBe(false);
  });

  test("a CRLF file is kept byte for byte, and a .env never enters the store", async () => {
    const w = world();
    w.put("crlf.txt", "x\r\ny");
    w.put(".env", "SECRET=1");
    await w.snaps.checkpoint("s1", w.folder, "t1");
    expect(w.git("cat-file", "-s", "refs/turns/t1:crlf.txt")).toBe("4");
    expect(w.git("ls-tree", "-r", "--name-only", "refs/turns/t1")).toBe("crlf.txt");
  });

  test("the repository config turns the watchers and conversions off", async () => {
    const w = world();
    w.put("a.txt", "a");
    await w.snaps.checkpoint("s1", w.folder, "t1");
    expect(w.git("config", "core.fsmonitor")).toBe("false");
    expect(w.git("config", "core.untrackedCache")).toBe("false");
    expect(w.git("config", "core.autocrlf")).toBe("false");
    expect(existsSync(join(w.folder, ".git"))).toBe(false);
  });

  test("no hook runs", async () => {
    const w = world();
    w.put("a.txt", "a");
    await w.snaps.checkpoint("s1", w.folder, "t1");
    const marker = join(w.base, "hook-ran");
    for (const dir of [join(w.hidden, "hooks"), join(w.hidden, "no-hooks")]) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "pre-commit"), `#!/bin/sh\necho x > "${marker.replaceAll("\\", "/")}"\n`);
    }
    w.put("a.txt", "b");
    await w.snaps.checkpoint("s1", w.folder, "t2");
    expect(existsSync(marker)).toBe(false);
  });
});

describe("the lock", () => {
  test("two concurrent checkpoints of one session do not overlap", async () => {
    const log: string[] = [];
    const run: GitRunner = (args, cwd, options) => {
      const sub = args.find((arg) => ["commit", "update-ref"].includes(arg));
      if (sub === "commit") {
        log.push(`commit ${args[args.length - 1]}`);
      } else if (sub === "update-ref") {
        log.push(`ref ${args[args.length - 2]}`);
      }
      return runGit(args, cwd, options);
    };
    const w = world({ run });
    w.put("a.txt", "a");
    await Promise.all([w.snaps.checkpoint("s1", w.folder, "ta"), w.snaps.checkpoint("s1", w.folder, "tb")]);
    await w.snaps.settled("s1");
    expect(log.map((line) => line.split(" ")[0])).toEqual(["commit", "ref", "commit", "ref"]);
    expect(existsSync(join(w.snapshotsDir, "s1.lock"))).toBe(false);
  });
});

describe("off with a reason", () => {
  test.each([
    ["no folder", (w: ReturnType<typeof world>) => w.snaps.checkpoint("s1", null, "t1"), SnapshotOff.NoFolder],
    ["a missing folder", (w: ReturnType<typeof world>) => w.snaps.checkpoint("s1", join(w.base, "nope"), "t1"), SnapshotOff.NoFolder],
    ["the home folder", (w: ReturnType<typeof world>) => w.snaps.checkpoint("s1", homedir(), "t1"), SnapshotOff.HomeOrRoot],
    ["a drive root", (w: ReturnType<typeof world>) => w.snaps.checkpoint("s1", parse(w.base).root, "t1"), SnapshotOff.HomeOrRoot],
  ])("%s", async (_name, call, reason) => {
    const w = world();
    expect(await call(w)).toEqual({ off: reason });
  });

  test("more files than the cap", async () => {
    const w = world({ maxFiles: 3 });
    for (const name of ["1", "2", "3", "4"]) {
      w.put(`${name}.txt`, name);
    }
    expect(await w.snaps.checkpoint("s1", w.folder, "t1")).toEqual({ off: SnapshotOff.TooManyFiles });
  });
});

describe("processes", () => {
  test.skipIf(process.platform !== "win32")("no git process or fsmonitor daemon is left after a checkpoint", async () => {
    const w = world();
    w.put("a.txt", "a");
    await w.snaps.checkpoint("s1", w.folder, "t1");
    const query = "Get-CimInstance Win32_Process | Where-Object { $_.Name -like 'git*' } | ForEach-Object { $_.CommandLine }";
    const out = Bun.spawnSync(["powershell", "-NoProfile", "-Command", query], { stdout: "pipe" }).stdout.toString();
    const mine = out.split("\n").filter((line) => line.includes(basename(w.base)) || line.includes("fsmonitor--daemon"));
    expect(mine).toEqual([]);
  });
});

describe("stat, diff and restore between two snapshots", () => {
  const names = (folder: string): string[] => readdirSync(folder).sort();

  test.each([
    ["modify", "modified a.txt", ["a.txt"]],
    ["rename", "renamed a.txt>z.txt", ["a.txt"]],
    ["case-only rename", "renamed Case.txt>case.txt", ["Case.txt", "a.txt"]],
    ["delete", "deleted a.txt", ["a.txt"]],
    ["add", "added b.txt", ["a.txt"]],
  ])("restore puts a %s back", async (name, expected, after) => {
    const w = world();
    const edit = rows.find((row) => row[0] === name)?.[1] ?? rows.find((row) => row[0] === "case-only rename")![1];
    const before = rows.find((row) => row[0] === name)?.[3];
    w.put("a.txt", "alpha");
    before?.(w);
    await w.snaps.checkpoint("s1", w.folder, "t1");
    edit(w);
    await w.snaps.checkpoint("s1", w.folder, "t2");
    const done = await w.snaps.restore("s1", "t1", "t2");
    expect("undone" in done && done.undone.map((c) => (c.from ? `${c.status} ${c.from}>${c.path}` : `${c.status} ${c.path}`))).toEqual([expected]);
    expect(names(w.folder)).toEqual(after);
    expect(readFileSync(join(w.folder, "a.txt"), "utf8")).toBe("alpha");
  });

  test("line counts are given, a binary file has none, and the diff of a path is its hunks", async () => {
    const w = world();
    w.put("a.txt", "1\n2\n3\n");
    await w.snaps.checkpoint("s1", w.folder, "t1");
    w.put("a.txt", "1\n2\n3\n4\n");
    w.put("img.bin", Buffer.from([0, 1, 2, 0]));
    await w.snaps.checkpoint("s1", w.folder, "t2");
    const stat = await w.snaps.stat("s1", "t1", "t2");
    expect("files" in stat && stat.files.map((f) => [f.path, f.added, f.removed])).toEqual([["a.txt", 1, 0], ["img.bin", null, null]]);
    const diff = await w.snaps.diff("s1", "t1", "t2", "a.txt");
    expect("files" in diff && diff.files[0]?.hunks[0]?.lines.map((line) => line.kind)).toEqual(["same", "same", "same", "added"]);
    const all = await w.snaps.diff("s1", "t1", "t2");
    expect("files" in all && all.files.map((f) => [f.path, f.binary])).toEqual([["a.txt", false], ["img.bin", true]]);
  });

  test("turns are listed in the order their start snapshots were taken", async () => {
    const w = world();
    w.put("a.txt", "a");
    for (const id of ["tb.base", "tb", "ta.base", "ta", "tc.base"]) {
      await w.snaps.checkpoint("s1", w.folder, id);
    }
    expect(await w.snaps.turns("s1")).toEqual([{ turnId: "tb", ended: true }, { turnId: "ta", ended: true }, { turnId: "tc", ended: false }]);
  });
});

describe("the file listing", () => {
  test("a walk of many files lets the event loop run", async () => {
    const w = world({ useGitList: false });
    for (let i = 0; i < 1000; i++) w.put(`d${i % 10}/f${i}.txt`, "x");
    let ticks = 0;
    const timer = setInterval(() => { ticks += 1; }, 1);
    const out = await w.snaps.checkpoint("s1", w.folder, "t1");
    clearInterval(timer);
    expect(out).toMatchObject({ files: 1000 });
    expect(ticks).toBeGreaterThan(3);
  }, 60_000);

  test("a git repository is listed by git: ignored files are not snapshotted, others are", async () => {
    const w = world();
    runGit(["init", "-q"], w.folder);
    w.put(".gitignore", "ignored.txt\n");
    w.put("ignored.txt", "i");
    w.put("kept.txt", "k");
    const out = await w.snaps.checkpoint("s1", w.folder, "t1");
    expect(out).toMatchObject({ files: 2 });
    expect(w.git("ls-tree", "-r", "--name-only", "refs/turns/t1").split("\n").sort()).toEqual([".gitignore", "kept.txt"]);
  }, 60_000);
});
