import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { MAIN_CHECKOUT_IN_TASK, bashDescription, bashUnasked } from "@agent-harness/agent/tools/Bash";
import { BASH_INSIDE_FOLDER } from "@agent-harness/agent/tools/ShellWrites";
import { builtinTools } from "@agent-harness/agent/tools/Builtin";
import { AiToolAccess, AiToolInvocationSchema, aiToolListEverything, aiToolListOf } from "@agent-harness/agent/tools/Contract";
import type { AiToolOutcome } from "@agent-harness/agent/tools/Contract";
import { chooseShell } from "@agent-harness/agent/tools/Shell";
import type { ShellKind, ShellSpec } from "@agent-harness/agent/tools/Shell";
import { WorkspaceAccess, sessionWorkspaces } from "@agent-harness/agent/tools/Workspaces";
import type { WorkspaceFolder } from "@agent-harness/agent/tools/Workspaces";


const SESSION = "33333333-3333-4333-8333-333333333333";
const base = mkdtempSync(join(tmpdir(), "ah-bash-"));
const work = join(base, "work");
const given = join(base, "given");
const linked = join(base, "linked");
const tree = join(base, "task", "api");
for (const folder of [given, linked, tree, join(given, ".ssh")]) {
  mkdirSync(folder, { recursive: true });
}
afterAll(() => rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

const folders: WorkspaceFolder[] = [{ path: given, access: WorkspaceAccess.Ask }, { path: linked, access: WorkspaceAccess.Ask }, { path: tree, access: WorkspaceAccess.Ask }];
const runtime = builtinTools(sessionWorkspaces({ option: work, fallback: "unused" }), { folders: () => folders, checkouts: () => [{ name: "api", main: linked, worktree: tree }] });

async function bash(input: Record<string, unknown>): Promise<AiToolOutcome> {
  return await runtime.invoke(AiToolInvocationSchema.parse({ callId: "c1", tool: "bash", input, enabled: aiToolListOf(["bash"]), conversationId: SESSION.replaceAll("-", "") }));
}
const textOf = (outcome: AiToolOutcome): string => (outcome.kind === "completed" ? outcome.output : outcome.kind === "failed" ? `${outcome.error.code}: ${outcome.error.message}` : "");
const where = (): string => {
  const kind = chooseShell().kind;
  // Git Bash prints a POSIX path with `pwd`; `pwd -W` prints the Windows form.
  return kind === "pwsh" || kind === "powershell" ? "(Get-Location).Path" : kind === "git_bash" ? "pwd -W" : "pwd";
};
const slashes = (path: string): string => path.replaceAll("\\", "/").toLowerCase();

describe("the bash tool", () => {
  test("is the one tool served by default, and it can change things (so a person approves it)", async () => {
    const specs = await runtime.tools(aiToolListEverything());
    expect(specs.map((spec) => [spec.tool.name, spec.access])).toEqual([["bash", AiToolAccess.Delete]]);
  });

  test("its description names the real shell and the OS, per host", async () => {
    const describedWith = async (shell: ShellSpec): Promise<string> => (await builtinTools(base, { shell }).tools(aiToolListEverything()))[0]?.tool.description ?? "";
    expect(await describedWith({ kind: "pwsh", executable: "pwsh", os: "Windows" })).toContain("PowerShell 7 (`pwsh`) on Windows");
    expect(await describedWith({ kind: "bash", executable: "bash", os: "Linux" })).toContain("bash (`bash -c`) on Linux");
  });

  test("runs in the session's working folder, and says the exit code", async () => {
    const out = textOf(await bash({ command: where() }));
    expect(out.startsWith("[exit 0 in ")).toBe(true);
    expect(slashes(out)).toContain(slashes(join(work, SESSION)));
  });

  test("a failing command is a result, not a failed call", async () => {
    const out = await bash({ command: "exit 3" });
    expect(out.kind).toBe("completed");
    expect(textOf(out)).toContain("[exit 3 in ");
  });

  test("a command over its time is killed and the result says so", async () => {
    const slow = chooseShell().kind === "pwsh" || chooseShell().kind === "powershell" ? "Start-Sleep -Seconds 30" : "sleep 30";
    const timedOut = await bash({ command: slow, timeout_seconds: 1 });
    expect(timedOut.kind).toBe("completed");
    expect(textOf(timedOut)).toContain("timed out after");
    expect(textOf(timedOut)).toContain("limit 1 s");
    expect(textOf(timedOut)).toContain("no exit code");
    expect(textOf(timedOut)).not.toContain("[exit ");
  }, 30_000);

  test.each([
    [undefined, true], [1, true], [120, true], [3600, true],
    [0, false], [-1, false], [1.5, false], [3601, false], [120_000, false], [180_000, false],
  ])("timeout_seconds %s is accepted: %s", async (requested, accepted) => {
    const outcome = await bash({ command: "exit 0", ...(requested === undefined ? {} : { timeout_seconds: requested }) });
    expect(outcome.kind).toBe(accepted ? "completed" : "failed");
    if (!accepted && outcome.kind === "failed") expect(outcome.error.code).toBe("invalid_input");
  });

  test.each<[ShellKind, string, string]>([
    ["bash", "nohup", "Start-Process"],
    ["sh", "nohup", "Start-Process"],
    ["git_bash", "nohup", "Start-Process"],
    ["wsl", "nohup", "Start-Process"],
    ["pwsh", "Start-Process", "nohup"],
    ["powershell", "Start-Process", "nohup"],
    ["cmd", "start /b", "nohup"],
  ])("the description of %s teaches %s and not %s", (kind, wanted, other) => {
    const text = bashDescription({ kind, executable: kind, os: "X" });
    expect(text).toContain(wanted);
    expect(text).not.toContain(other);
    expect(text).toContain("at most 3600");
  });

  test.each([
    ["a given folder", given, null],
    ["a folder inside the working folder", ".", null],
    ["a folder that is not given", base, "outside_root"],
    ["a path that climbs out", "../..", "outside_root"],
    ["a file", join(given, "x.txt"), "not_a_folder"],
    ["a place of keys", join(given, ".ssh"), "secret_path"],
  ])("workdir: %s", async (_name, workdir, code) => {
    writeFileSync(join(given, "x.txt"), "x");
    mkdirSync(join(work, SESSION), { recursive: true });
    const out = textOf(await bash({ command: "exit 0", workdir }));
    expect(code === null ? out.startsWith("[exit 0") : out.startsWith(`${code}:`)).toBe(true);
  });

  test("a linked checkout of a repo that has a task folder is refused, and its worktree is not", async () => {
    const refused = textOf(await bash({ command: "exit 0", workdir: linked }));
    expect(refused.startsWith(`${MAIN_CHECKOUT_IN_TASK}:`)).toBe(true);
    expect(refused).toContain(tree);
    expect(textOf(await bash({ command: "exit 0", workdir: tree }))).toContain("[exit 0");
  });
});

describe("the whole output of a cut command", () => {
  const spillDir = join(base, "tool-output");
  const spilling = builtinTools(sessionWorkspaces({ option: work, fallback: "unused" }), { spillDir });
  const run = async (script: string): Promise<string> => {
    const file = join(base, "out.js");
    writeFileSync(file, script);
    const quoted = (path: string): string => `'${path.replaceAll("'", "''")}'`;
    const shell = chooseShell();
    const command = shell.kind === "pwsh" || shell.kind === "powershell" ? `& ${quoted(process.execPath)} ${quoted(file)}` : `"${process.execPath}" "${file}"`;
    const outcome = await spilling.invoke(AiToolInvocationSchema.parse({ callId: "c2", tool: "bash", input: { command }, enabled: aiToolListOf(["bash"]), conversationId: SESSION }));
    return textOf(outcome);
  };
  const lines = (count: number): string => Array.from({ length: count }, (_, i) => `line ${i}\n`).join("");
  const folderOfSession = join(spillDir, SESSION.replaceAll("-", ""));

  test.each<[string, number, boolean]>([
    ["under the cap: no file, no marker", 100, false],
    ["200 KB: the file holds all of it, the marker names the file", 20_000, true],
  ])("%s", async (_name, count, spilled) => {
    rmSync(spillDir, { recursive: true, force: true });
    const out = await run(`process.stdout.write(${JSON.stringify(lines(count))})`);
    expect(out).toContain("[exit 0 in ");
    expect(existsSync(folderOfSession) ? readdirSync(folderOfSession).length : 0).toBe(spilled ? 1 : 0);
    if (spilled) {
      const [name = ""] = readdirSync(folderOfSession);
      const path = join(folderOfSession, name);
      expect(out).toMatch(/\[\d+ bytes cut; full output in /);
      expect(out).toContain(path);
      expect(readFileSync(path, "utf8")).toBe(lines(count));
    } else {
      expect(out).not.toContain("bytes cut");
    }
  });

  test("the description names the file only when there is one", async () => {
    const described = async (runtimeOf: typeof spilling): Promise<string> => (await runtimeOf.tools(aiToolListEverything()))[0]?.tool.description ?? "";
    expect(await described(spilling)).toContain("the marker names a file with the full output");
    expect(await described(runtime)).not.toContain("the marker names a file");
  });
});

describe("which calls need no asking", () => {
  const full: WorkspaceFolder[] = [{ path: given, access: WorkspaceAccess.Full }, { path: linked, access: WorkspaceAccess.Ask }];
  test.each<[string, Record<string, unknown>, boolean]>([
    ["a read-only command", { command: "git status" }, true],
    ["a risky command", { command: "rm -rf x" }, false],
    ["a command nothing knows", { command: "make" }, false],
    ["a risky command in a full folder", { command: "rm -rf x", workdir: given }, true],
    ["a risky command in an ask folder", { command: "rm -rf x", workdir: linked }, false],
    ["a risky command with no workdir (the session's own folder)", { command: "rm -rf x" }, false],
  ])("%s", (_name, input, unasked) => {
    expect(bashUnasked(input, full)).toBe(unasked);
  });
});

describe("accept edits: the bash:inside_folder rule", () => {
  const session = (allow: readonly string[]) => ({ allow, root: work, shell: "pwsh" as ShellKind });
  test.each<[string, Record<string, unknown>, readonly string[], boolean]>([
    ["a write inside the folder, with the token", { command: "Set-Content x.txt v" }, [BASH_INSIDE_FOLDER], true],
    ["the same write without the token", { command: "Set-Content x.txt v" }, [], false],
    ["a write outside the folder, with the token", { command: "Set-Content ..\\x.txt v" }, [BASH_INSIDE_FOLDER], false],
    ["a delete of the folder itself, with the token", { command: "Remove-Item -Recurse ." }, [BASH_INSIDE_FOLDER], false],
    ["a workdir outside the folder, with the token", { command: "Set-Content x.txt v", workdir: given }, [BASH_INSIDE_FOLDER], false],
    ["a workdir inside the folder, with the token", { command: "Set-Content x.txt v", workdir: "sub" }, [BASH_INSIDE_FOLDER], true],
  ])("%s", (_name, input, allow, unasked) => {
    expect(bashUnasked(input, [], session(allow))).toBe(unasked);
  });
});
