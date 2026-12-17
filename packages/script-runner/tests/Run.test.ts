import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { buildEnv } from "../src/Env.ts";
import { resolveRuntime } from "../src/Resolve.ts";
import { clampTimeout, run } from "../src/Run.ts";
import { ScriptLanguage, type RunRequest } from "../src/Types.ts";

let root: string;
let work: string;
let data: string;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "script-runner-"));
  work = join(root, "work");
  data = join(root, "data");
  mkdirSync(work);
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

function script(name: string, body: string): string {
  const file = join(work, name);
  writeFileSync(file, body);
  return file;
}
function request(file: string, over: Partial<RunRequest> = {}): RunRequest {
  return { language: ScriptLanguage.typescript, file, cwd: work, input: {}, dataDir: data, ...over };
}

const READ_STDIN = `const input = JSON.parse(await Bun.stdin.text());\n`;

describe("typescript scripts", () => {
  test("JSON in on stdin, envelope out", async () => {
    const file = script("echo.ts", `${READ_STDIN}console.log(JSON.stringify({ ok: true, text: "hi " + input.name, files: ["a.txt"] }));`);
    const result = await run(request(file, { input: { name: "bob" } }));
    expect(result).toMatchObject({ status: "finished", unstructured: false, text: "hi bob", envelope: { ok: true, files: ["a.txt"] } });
  });

  test("non-zero exit fails with the stderr tail", async () => {
    const file = script("fail.ts", `console.error("boom happened"); process.exit(3);`);
    const result = await run(request(file));
    expect(result).toMatchObject({ status: "failed", exitCode: 3 });
    expect(result.stderrTail).toContain("boom happened");
    expect(readFileSync(join(data, "stderr.log"), "utf8")).toContain("boom happened");
  });

  test("stdout that is not an envelope is returned raw and marked unstructured", async () => {
    const file = script("raw.ts", `console.log("just words");`);
    expect(await run(request(file))).toMatchObject({ status: "finished", unstructured: true, envelope: null, text: "just words\n" });
  });

  test("a long stdout is cut and spilled to a file", async () => {
    const file = script("big.ts", `console.log("x".repeat(5000));`);
    const result = await run(request(file, { maxOutputBytes: 1000 }));
    expect(result).toMatchObject({ status: "finished", unstructured: true });
    if (result.status === "finished") {
      expect(result.cutBytes).toBeGreaterThan(0);
      expect(readFileSync(result.spillPath!, "utf8")).toHaveLength(5001);
    }
  });

  test("the timeout kills the script", async () => {
    const file = script("slow.ts", `await new Promise(() => setInterval(() => {}, 1000));`);
    const result = await run(request(file, { timeoutMs: 700 }));
    expect(result).toMatchObject({ status: "timed_out", timeoutMs: 700 });
  }, 20_000);

  test("an abort kills the script", async () => {
    const file = script("slow2.ts", `await new Promise(() => setInterval(() => {}, 1000));`);
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 700);
    expect((await run(request(file, { signal: controller.signal }))).status).toBe("aborted");
  }, 20_000);

  test("a signal that is aborted already starts nothing", async () => {
    const file = script("never.ts", `console.log("ran")`);
    expect((await run(request(file, { signal: AbortSignal.abort() }))).status).toBe("aborted");
  });

  test("a bunfig.toml in the working folder is not executed", async () => {
    writeFileSync(join(work, "pre.ts"), `await Bun.write(${JSON.stringify(join(work, "pre-ran.txt"))}, "ran");`);
    writeFileSync(join(work, "bunfig.toml"), `preload = ["./pre.ts"]\n`);
    const file = script("plain.ts", `console.log(JSON.stringify({ ok: true, text: "plain", files: [] }));`);
    expect(await run(request(file))).toMatchObject({ status: "finished", text: "plain" });
    expect(await Bun.file(join(work, "pre-ran.txt")).exists()).toBe(false);
    rmSync(join(work, "bunfig.toml"));
  });

  test("the environment is an allow-list: a declared name passes, others do not", async () => {
    const file = script("env.ts", `console.log(JSON.stringify({ ok: true, text: [process.env.SR_DECLARED, process.env.SR_HIDDEN, process.env.PATH ? "path" : "nopath"].join("|"), files: [] }));`);
    process.env.SR_DECLARED = "yes";
    process.env.SR_HIDDEN = "leak";
    try {
      const result = await run(request(file, { env: ["SR_DECLARED"] }));
      expect(result).toMatchObject({ status: "finished", text: "yes||path" });
    } finally {
      delete process.env.SR_DECLARED;
      delete process.env.SR_HIDDEN;
    }
  });

  test("a failed run drops the cached runtime", async () => {
    const dropped: string[] = [];
    const file = script("fail2.ts", `process.exit(1)`);
    await run(request(file), { invalidate: (language) => dropped.push(language) });
    expect(dropped).toEqual(["typescript"]);
  });

  test("a runtime that cannot start is a failed run", async () => {
    const file = script("ok.ts", `console.log("{}")`);
    const result = await run(request(file), { resolve: async () => ({ language: ScriptLanguage.typescript, argv: [join(root, "no-such-program")], pathDirs: [], extraEnv: {} }) });
    expect(result.status).toBe("failed");
  });

  test("an input that is not an object is refused", async () => {
    await expect(run(request("x.ts", { input: [] as never }))).rejects.toMatchObject({ code: "bad_request" });
  });
});

describe("limits and env", () => {
  test.each([
    [undefined, 30_000],
    [5, 5],
    [0, 1],
    [9_999_999, 600_000],
    [Number.NaN, 30_000],
  ])("timeout %p becomes %p", (given, expected) => {
    expect(clampTimeout(given)).toBe(expected);
  });

  test("buildEnv: no parent variable except the allow-list", () => {
    const env = buildEnv({ parent: { SystemRoot: "C:\\Windows", Temp: "T", TMP: "T2", SECRET: "s", KEEP: "k", PATH: "p" }, platform: "win32", pathDirs: ["C:\\bun"], declared: ["KEEP", "PATH", "1bad"] });
    expect(Object.keys(env).sort()).toEqual(["KEEP", "PATH", "SystemRoot", "TEMP", "TMP"].sort());
    expect(env.PATH).toBe("C:\\bun;C:\\Windows\\System32;C:\\Windows");
    expect(env.TEMP).toBe("T");
  });
});

const bash = await resolveRuntime(ScriptLanguage.bash).catch(() => null);
describe("bash scripts", () => {
  test.skipIf(bash === null)("bash needs bash (or Git Bash on Windows) on this machine: stdin JSON in, envelope out", async () => {
    const file = script("hello.sh", `read -r line\necho '{"ok":true,"text":"bash ran","files":[]}'\n`);
    const result = await run(request(file, { language: ScriptLanguage.bash }));
    expect(result).toMatchObject({ status: "finished", text: "bash ran" });
  });
});
