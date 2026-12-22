import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isScriptName, runLocal } from "../../scripts/Local";

let root = "";
let out: string[] = [];
let err: string[] = [];

const run = (argv: string[]) => runLocal(argv, { root, stdout: (l) => out.push(l), stderr: (l) => err.push(l), stdio: "ignore" });
const addScript = (file: string, body = "") => {
  mkdirSync(join(root, "local", "scripts"), { recursive: true });
  writeFileSync(join(root, "local", "scripts", file), body);
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "local-runner-"));
  out = [];
  err = [];
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("bun run local", () => {
  it("lists the scripts, sorted, only .ts files", async () => {
    addScript("b.ts");
    addScript("a.ts");
    addScript("notes.md");
    expect(await run([])).toBe(0);
    expect(out).toEqual(["a", "b"]);
  });

  it("returns non-zero when there is no local folder", async () => {
    expect(await run([])).toBe(1);
    expect(err).toEqual(["no local/scripts folder"]);
  });

  it("runs a script with its arguments in the root and returns its exit code", async () => {
    addScript("probe.ts", `import { writeFileSync } from "node:fs";\nwriteFileSync("probe.txt", JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd() }));\nprocess.exit(3);\n`);
    expect(await run(["probe", "x", "--y"])).toBe(3);
    const seen = JSON.parse(readFileSync(join(root, "probe.txt"), "utf8"));
    expect(seen.args).toEqual(["x", "--y"]);
    expect(realpathSync(seen.cwd)).toBe(realpathSync(root));
  });

  it("returns non-zero for an unknown script", async () => {
    addScript("a.ts");
    expect(await run(["nope"])).toBe(1);
    expect(err).toEqual(["unknown local script: nope"]);
  });

  it.each(["../x", "a/b", "a\\b", "x.y", ""])("refuses the name %j", async (name) => {
    expect(isScriptName(name)).toBe(false);
    expect(await run([name])).toBe(1);
  });
});
